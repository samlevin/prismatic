import { expect, it, vi } from 'vitest';
import type { GitHubPort } from '../state/lib/github.ts';
import type { Sandbox } from './lib/sandbox.ts';
import { FakeGitHub } from '../state/lib/github.ts';
import { blobId } from './lib/acquisition.ts';
import { main } from './main.ts';
import { loadHistories } from '../../evals/lib/corpus.ts';
import { treeAtRound } from '../../evals/lib/history.ts';

const injected = vi.hoisted(() => ({
  port: undefined as GitHubPort | undefined,
  target: undefined as Sandbox | undefined,
}));
vi.mock('../state/lib/restGitHub.ts', () => ({
  RestGitHub: vi.fn(function () {
    return injected.port;
  }),
}));
vi.mock('./lib/sandbox.ts', () => ({ sandbox: async () => injected.target }));
vi.mock('./lib/provider.ts', () => ({
  pilotModel: () => ({
    infer: async () => ({
      text: JSON.stringify({ findings: [], assessments: [], limitations: [] }),
      usage: {
        input_tokens: 100,
        output_tokens: 20,
        input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
        output_tokens_details: { reasoning_tokens: 1 },
      },
    }),
  }),
}));

it('composes the publishing CLI, explicit manual attempts and interrupted recovery', async () => {
  const head = 'a'.repeat(40),
    base = 'b'.repeat(40);
  const store = new FakeGitHub(head);
  store.addAccount({ id: 1, login: 'pilot', type: 'User' }, 'admin');
  injected.port = store.client('pilot', 'personal');
  const history = loadHistories('evals/labeled/pilot').find(
    (item) => item.id === 'go-page-window-off-by-one',
  );
  if (history === undefined) throw new Error('Missing history');
  const tree = treeAtRound(history, 1);
  const blobs = new Map(
    [...tree].map(([path, lines]) => [path, Buffer.from(lines.join('\n'))]),
  );
  injected.target = {
    repoId: 1,
    baseRepoId: 1,
    baseRefName: 'main',
    headSha: head,
    mergeBaseSha: base,
    fork: false,
    currentHead: async () => head,
    source: {
      entries: async () =>
        [...blobs].map(([path, bytes]) => ({
          path,
          mode: '100644',
          oid: blobId(bytes),
          advertisedSize: bytes.length,
          revision: head,
        })),
      read: async (oid) =>
        [...blobs.values()].find((bytes) => blobId(bytes) === oid) as Buffer,
      unchangedSince: async () => false,
    },
  };
  const io = {
    env: { GITHUB_TOKEN: 'synthetic-token', OPENAI_API_KEY: 'synthetic-key' },
    fetch: vi.fn<typeof fetch>(),
    print: vi.fn(),
  };
  const args = [
    '--history',
    history.id,
    '--round',
    '1',
    '--repo',
    'test/sandbox',
    '--pr',
    '1',
    '--publish',
    '--approve-fork',
  ];
  expect(
    await main([...args, '--interrupt', 'after-record-persisted'], io),
  ).toBe(1);
  expect(await main(args, io)).toBe(0);
  expect(io.print).toHaveBeenLastCalledWith(
    expect.objectContaining({
      calls: 0,
      result: {
        kind: 'published',
        resumed: true,
        roundKey: expect.any(String),
      },
    }),
  );
  expect(await main([...args, '--attempt-id', '2'], io)).toBe(0);
  expect(io.print).toHaveBeenLastCalledWith(
    expect.objectContaining({ calls: 1 }),
  );
  expect(io.fetch).not.toHaveBeenCalled();
});
