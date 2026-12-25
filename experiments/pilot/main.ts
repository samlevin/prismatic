import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadHistories } from '../../evals/lib/corpus.ts';
import { treeAtRound } from '../../evals/lib/history.ts';
import { normalizeRepoPath } from '../../src/shared/path.ts';
import { RestGitHub } from '../state/lib/restGitHub.ts';
import { resolveExpectedPublisher } from '../state/lib/publisher.ts';
import { pilotModel } from './lib/provider.ts';
import { pilotReservationMicroUsd, runPilot } from './lib/runner.ts';
import { sandbox } from './lib/sandbox.ts';

export interface CliIo {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly fetch: typeof fetch;
  readonly print: (value: unknown) => void;
}

const values = new Set([
  '--history',
  '--round',
  '--repo',
  '--pr',
  '--budget-usd',
  '--attempt-id',
  '--interrupt',
  '--export-dir',
]);
const flags = new Set(['--publish', '--approve-fork']);

export async function main(
  args: readonly string[],
  io: CliIo,
): Promise<number> {
  try {
    const options = new Map<string, string>();
    for (let index = 0; index < args.length; index += 1) {
      const key = args[index] as string;
      if (options.has(key) || (!values.has(key) && !flags.has(key)))
        throw new Error('Invalid option.');
      const value = flags.has(key) ? 'true' : args[++index];
      if (value === undefined || value.startsWith('--'))
        throw new Error('Missing option value.');
      options.set(key, value);
    }
    const histories = loadHistories(
      fileURLToPath(new URL('../../evals/labeled/pilot', import.meta.url)),
    );
    const history = histories.find(
      (item) => item.id === options.get('--history'),
    );
    const round = Number(options.get('--round') ?? '1');
    if (
      history === undefined ||
      !Number.isSafeInteger(round) ||
      round < 1 ||
      round > history.source.rounds.length
    )
      throw new Error('Select a pilot history and valid round.');
    const tree = treeAtRound(history, round);
    const directory = options.get('--export-dir');
    if (directory !== undefined) {
      if (options.has('--publish')) throw new Error('Export cannot publish.');
      const root = resolve(directory);
      mkdirSync(root, { mode: 0o700 });
      for (const [path, lines] of tree) {
        const destination = resolve(root, normalizeRepoPath(path));
        mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
        writeFileSync(destination, lines.join('\n'), {
          mode: 0o600,
          flag: 'wx',
        });
      }
      io.print({
        kind: 'exported',
        history: history.id,
        round,
        files: tree.size,
      });
      return 0;
    }
    if (!options.has('--publish')) {
      io.print({
        kind: 'dry-run',
        history: history.id,
        round,
        files: tree.size,
        modelCalls: 0,
        githubWrites: 0,
        reservationUsd: pilotReservationMicroUsd / 1e6,
        suggestedBudgetUsd: 1,
        liveMeasurements: null,
      });
      return 0;
    }
    const token = io.env['GITHUB_TOKEN'];
    const apiKey = io.env['OPENAI_API_KEY'];
    const repository = options.get('--repo');
    const prNumber = Number(options.get('--pr'));
    const budgetUsd = Number(options.get('--budget-usd') ?? '1');
    const interrupt = options.get('--interrupt');
    if (interrupt !== undefined && interrupt !== 'after-record-persisted')
      throw new Error('Invalid interruption point.');
    if (!token || !apiKey || !repository)
      throw new Error('Live prerequisites missing.');
    if (!Number.isFinite(budgetUsd) || budgetUsd <= 0 || budgetUsd > 5)
      throw new Error(
        'Pilot budget must be greater than zero and at most five dollars.',
      );
    const target = await sandbox(repository, prNumber, token, io.fetch);
    const github = new RestGitHub({
      token,
      repository,
      prNumber,
      fetch: io.fetch,
    });
    github.headSha = target.currentHead;
    const publisher = await resolveExpectedPublisher(
      { kind: 'cli-personal-token' },
      github,
    );
    const attempt = options.get('--attempt-id');
    const result = await runPilot({
      context: {
        github,
        publisher,
        identity: { repoId: target.repoId, prNumber },
        config: { publishInline: false, progressComments: 'never' },
        ...(interrupt === undefined
          ? {}
          : {
              interrupt: (point: string) => {
                if (point === interrupt)
                  throw new Error('Simulated interruption.');
              },
            }),
      },
      review: {
        repoId: target.repoId,
        prNumber,
        baseRepoId: target.baseRepoId,
        baseRefName: target.baseRefName,
        mergeBaseSha: target.mergeBaseSha,
        headSha: target.headSha,
      },
      source: target.source,
      approvedTree: tree,
      purpose: `${history.pullRequest.title}\n${history.pullRequest.body}`,
      fork: target.fork,
      approved: options.has('--approve-fork'),
      limitMicroUsd: Math.floor(budgetUsd * 1e6),
      model: pilotModel(apiKey, io.fetch),
      secrets: [token, apiKey],
      ...(attempt === undefined
        ? {}
        : { manual: { kind: 'dispatch', id: Number(attempt) } }),
    });
    io.print({
      history: history.id,
      round,
      ...result,
      cacheAgeSeconds: null,
      qualityClaim: false,
    });
    return [
      'published',
      'duplicate',
      'status-restored',
      'no-new-eligible-changes',
    ].includes(result.result.kind)
      ? 0
      : 1;
  } catch {
    // Provider and transport errors may carry source or credentials.
    io.print({
      kind: 'blocked',
      message:
        'Pilot stopped. Check the documented prerequisites, options and authenticated sandbox journal. No raw error is printed.',
    });
    return 1;
  }
}

if (import.meta.main)
  process.exitCode = await main(process.argv.slice(2), {
    env: process.env,
    fetch: globalThis.fetch,
    print: (value) => console.log(JSON.stringify(value)),
  });
