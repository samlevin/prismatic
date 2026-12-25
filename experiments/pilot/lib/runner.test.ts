import { describe, expect, it, vi } from 'vitest';
import { FakeGitHub } from '../../state/lib/github.ts';
import { resolveExpectedPublisher } from '../../state/lib/publisher.ts';
import { loadState } from '../../state/lib/protocol.ts';
import { blobId } from './acquisition.ts';
import { runPilot, pilotReservationMicroUsd } from './runner.ts';
import type { PilotInput } from './runner.ts';

const head = 'a'.repeat(40);
const usage = {
  input_tokens: 100,
  output_tokens: 50,
  input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
  output_tokens_details: { reasoning_tokens: 10 },
};
const finding = {
  title: 'Empty input fails',
  body: 'An empty input reaches the unchecked access.',
  severity: 'high',
  evidence: { path: 'src/a.ts', line: 1 },
};
const response = (findings: unknown[] = [], assessments: unknown[] = []) => ({
  text: JSON.stringify({ findings, assessments, limitations: [] }),
  usage,
});

async function setup() {
  const github = new FakeGitHub(head);
  github.addAccount({ id: 1, login: 'pilot', type: 'User' }, 'admin');
  const client = github.client('pilot', 'personal');
  const publisher = await resolveExpectedPublisher(
    { kind: 'cli-personal-token' },
    client,
  );
  const bytes = Buffer.from('export const x = 1;');
  const source = {
    entries: vi.fn(async () => [
      {
        path: 'src/a.ts',
        oid: blobId(bytes),
        mode: '100644',
        advertisedSize: bytes.length,
        revision: head,
      },
    ]),
    read: vi.fn(async () => bytes),
    unchangedSince: vi.fn(async () => false),
  };
  const model = {
    infer: vi.fn(async (...args: [string]) => {
      void args;
      return response();
    }),
  };
  const input: PilotInput = {
    context: {
      github: client,
      publisher,
      identity: { repoId: 1, prNumber: 1 },
      config: { publishInline: false, progressComments: 'never' },
    },
    review: {
      repoId: 1,
      prNumber: 1,
      baseRepoId: 1,
      baseRefName: 'main',
      headSha: head,
      mergeBaseSha: 'b'.repeat(40),
    },
    source,
    approvedTree: new Map([['src/a.ts', [bytes.toString()]]]),
    purpose: 'Review this synthetic function.',
    fork: false,
    approved: false,
    limitMicroUsd: 1_000_000,
    model,
    secrets: [],
  };
  return { github, client, source, model, input };
}

describe('thin pilot lifecycle', () => {
  it('publishes once, survives a fresh process, and deduplicates the same head without acquisition', async () => {
    const s = await setup();
    expect((await runPilot(s.input)).result.kind).toBe('published');
    s.source.entries.mockClear();
    expect((await runPilot({ ...s.input })).result.kind).toBe('duplicate');
    expect(s.source.entries).not.toHaveBeenCalled();
    expect(s.model.infer).toHaveBeenCalledTimes(1);
  });
  it('assesses a fix using persisted finding identity', async () => {
    const s = await setup();
    s.model.infer.mockResolvedValueOnce(response([finding]));
    await runPilot(s.input);
    s.github.setHead('c'.repeat(40));
    s.model.infer.mockImplementationOnce(async (prompt) => {
      const data = JSON.parse(prompt) as { prior: { id: string }[] };
      return response(
        [],
        [
          {
            id: data.prior[0]?.id,
            status: 'fixed',
            evidence: finding.evidence,
          },
        ],
      );
    });
    const next = {
      ...s.input,
      review: { ...s.input.review, headSha: 'c'.repeat(40) },
    };
    expect((await runPilot(next)).result.kind).toBe('published');
    expect(s.github.comments('issue').at(-1)?.body).toContain('0 open finding');
  });
  it('resumes a validated interrupted publication with zero model or blob calls', async () => {
    const s = await setup();
    const interrupt = (point: string) => {
      if (point === 'after-record-persisted')
        throw new Error('simulated restart');
    };
    await expect(
      runPilot({ ...s.input, context: { ...s.input.context, interrupt } }),
    ).rejects.toThrow('simulated restart');
    s.source.entries.mockClear();
    const result = await runPilot(s.input);
    expect(result.calls).toBe(0);
    expect(result.result).toMatchObject({ kind: 'published', resumed: true });
    expect(s.source.entries).not.toHaveBeenCalled();
  });
  it('allows a same-head explicit manual attempt', async () => {
    const s = await setup();
    await runPilot(s.input);
    expect(
      (await runPilot({ ...s.input, manual: { kind: 'dispatch', id: 2 } }))
        .result.kind,
    ).toBe('published');
    expect(s.model.infer).toHaveBeenCalledTimes(2);
  });
  it('gates forks before any retrieval, mutation or model call', async () => {
    const s = await setup();
    expect((await runPilot({ ...s.input, fork: true })).result.kind).toBe(
      'awaiting-approval',
    );
    expect(s.github.writes).toBe(0);
    expect(s.source.entries).not.toHaveBeenCalled();
    expect(
      (await runPilot({ ...s.input, fork: true, approved: true })).result.kind,
    ).toBe('published');
  });
  it('does not reserve or infer with no eligible source', async () => {
    const s = await setup();
    expect(
      (
        await runPilot({
          ...s.input,
          source: { ...s.source, entries: async () => [] },
          approvedTree: new Map(),
        })
      ).result.kind,
    ).toBe('no-eligible-source');
    expect(s.github.writes).toBe(0);
    expect(s.model.infer).not.toHaveBeenCalled();
  });
  it('makes no call when a new head has an identical tree', async () => {
    const s = await setup();
    await runPilot(s.input);
    s.github.setHead('c'.repeat(40));
    s.source.unchangedSince.mockResolvedValue(true);
    expect(
      (
        await runPilot({
          ...s.input,
          review: { ...s.input.review, headSha: 'c'.repeat(40) },
        })
      ).result.kind,
    ).toBe('no-new-eligible-changes');
    expect(s.model.infer).toHaveBeenCalledTimes(1);
  });
  it('refuses stale heads before reading source', async () => {
    const s = await setup();
    s.github.setHead('c'.repeat(40));
    expect((await runPilot(s.input)).result.kind).toBe('stale');
    expect(s.source.entries).not.toHaveBeenCalled();
  });
  it('enforces the durable spend ceiling and preserves uncertain reservations', async () => {
    const s = await setup();
    expect((await runPilot({ ...s.input, limitMicroUsd: 1 })).result.kind).toBe(
      'budget-exhausted',
    );
    expect(s.github.writes).toBe(0);
    s.model.infer.mockRejectedValue(new Error('timeout'));
    expect((await runPilot(s.input)).result.kind).toBe('inference-uncertain');
    expect(
      (await runPilot({ ...s.input, limitMicroUsd: pilotReservationMicroUsd }))
        .result.kind,
    ).toBe('inference-uncertain');
    expect(
      (
        await runPilot({
          ...s.input,
          limitMicroUsd: pilotReservationMicroUsd,
          manual: { kind: 'dispatch', id: 2 },
        })
      ).result.kind,
    ).toBe('budget-exhausted');
    expect(s.model.infer).toHaveBeenCalledTimes(1);
  });
  it('settles known invalid responses and holds unknown usage', async () => {
    const s = await setup();
    s.model.infer.mockResolvedValueOnce({ text: '{}', usage });
    expect((await runPilot(s.input)).result.kind).toBe('inference-failed');
    s.model.infer.mockResolvedValueOnce({
      text: '{}',
      usage: {} as typeof usage,
    });
    expect(
      (await runPilot({ ...s.input, manual: { kind: 'dispatch', id: 2 } }))
        .result.kind,
    ).toBe('inference-uncertain');
  });
  it.each([0, -1, Infinity, 0.1])(
    'rejects invalid ceilings',
    async (limitMicroUsd) => {
      const s = await setup();
      await expect(runPilot({ ...s.input, limitMicroUsd })).rejects.toThrow(
        'spend ceiling',
      );
    },
  );
  it('refuses invalid manual identities and masks purpose secrets', async () => {
    const s = await setup();
    await expect(
      runPilot({ ...s.input, manual: { kind: 'dispatch', id: 0 } }),
    ).rejects.toThrow();
    await runPilot({
      ...s.input,
      purpose: 'known-private-credential',
      secrets: ['known-private-credential'],
    });
    expect(s.model.infer.mock.calls[0]?.[0]).not.toContain(
      'known-private-credential',
    );
  });
  it('stops on journal loss without acquiring source or calling again', async () => {
    const s = await setup();
    await runPilot(s.input);
    const state = await loadState({
      ...s.input.context,
      model: {
        infer: async () => {
          throw new Error();
        },
      },
    });
    for (const shard of state.view.chain) s.github.delete(shard.commentId);
    const result = await runPilot(s.input);
    expect(result.result.kind).toBe('recovery-required');
    expect(result.calls).toBe(0);
  });
});

it('keeps all thirteen rounds in the authenticated ledger', async () => {
  const s = await setup();
  for (let round = 1; round <= 13; round += 1) {
    const sha = round.toString(16).padStart(40, '0');
    s.github.setHead(sha);
    expect(
      (
        await runPilot({
          ...s.input,
          review: { ...s.input.review, headSha: sha },
        })
      ).result.kind,
    ).toBe('published');
  }
  expect(s.model.infer).toHaveBeenCalledTimes(13);
  const state = await loadState({
    ...s.input.context,
    model: {
      infer: async () => {
        throw new Error();
      },
    },
  });
  expect(state.ledger.manifests.size).toBe(13);
  expect(state.ledger.spend.heldMicroUsd).toBe(0);
  expect(state.ledger.spend.settledMicroUsd).toBeGreaterThan(0);
});

it('runs every pilot history through the offline plumbing without treating labels as model output', async () => {
  const { loadHistories } = await import('../../../evals/lib/corpus.ts');
  const { treeAtRound } = await import('../../../evals/lib/history.ts');
  const histories = loadHistories('evals/labeled/pilot');
  expect(histories).toHaveLength(10);
  for (const history of histories) {
    const s = await setup();
    for (const round of history.source.rounds) {
      const headSha = round.number.toString(16).padStart(40, '0');
      s.github.setHead(headSha);
      const tree = treeAtRound(history, round.number);
      const blobs = [...tree].map(([path, lines]) => ({
        path,
        bytes: Buffer.from(lines.join('\n')),
      }));
      const source = {
        unchangedSince: async () => false,
        entries: async () =>
          blobs.map(({ path, bytes }) => ({
            path,
            oid: blobId(bytes),
            mode: '100644',
            advertisedSize: bytes.length,
            revision: headSha,
          })),
        read: async (oid: string) =>
          blobs.find(({ bytes }) => blobId(bytes) === oid)?.bytes as Buffer,
      };
      const result = await runPilot({
        ...s.input,
        review: { ...s.input.review, headSha },
        source,
        approvedTree: tree,
      });
      expect(['published', 'no-eligible-source']).toContain(result.result.kind);
    }
  }
});
