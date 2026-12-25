import type { Candidate } from '../../fetch/lib/admission.ts';
import type { SourcePort } from './acquisition.ts';
import { field, sha } from '../../fetch/lib/githubPayload.ts';

export interface Sandbox {
  readonly repoId: number;
  readonly baseRepoId: number;
  readonly baseRefName: string;
  readonly mergeBaseSha: string;
  readonly headSha: string;
  readonly fork: boolean;
  readonly source: SourcePort;
  currentHead(): Promise<string>;
}

// No endpoint, URL or repository can come from model output or a PR body.
export async function sandbox(
  repository: string,
  pr: number,
  token: string,
  fetcher: typeof fetch,
): Promise<Sandbox> {
  if (
    !/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(repository) ||
    repository.toLowerCase() === 'samlevin/prismatic' ||
    !Number.isSafeInteger(pr) ||
    pr <= 0
  ) {
    throw new Error(
      'Select a dedicated sandbox repository and positive PR number.',
    );
  }
  const request = async (
    path: string,
    limit = 2 * 1024 * 1024,
  ): Promise<unknown> => {
    const response = await fetcher(
      `https://api.github.com/repos/${repository}/${path}`,
      {
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (!response.ok || response.body === null)
      throw new Error(`Sandbox API failed (${response.status}).`);
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.length;
      if (size > limit) {
        await reader.cancel();
        throw new Error('Sandbox API response exceeds limit.');
      }
      chunks.push(next.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  };
  const pull = await request(`pulls/${pr}`);
  if (field(pull, 'state') !== 'open' || field(pull, 'locked') === true)
    throw new Error('Sandbox PR is not open and writable.');
  const headSha = sha(field(pull, 'head', 'sha'), 'head');
  const baseSha = sha(field(pull, 'base', 'sha'), 'base');
  const repoId = field(pull, 'base', 'repo', 'id');
  const headRepoId = field(pull, 'head', 'repo', 'id');
  const baseRefName = field(pull, 'base', 'ref');
  if (
    !Number.isSafeInteger(repoId) ||
    (repoId as number) <= 0 ||
    !Number.isSafeInteger(headRepoId) ||
    typeof baseRefName !== 'string'
  )
    throw new Error('Malformed sandbox identity.');
  // The compare endpoint embeds patches, including excluded files. Walk
  // commit metadata only; the thin pilot accepts linear sandbox histories.
  const commits = new Map<string, unknown>();
  let cursor = headSha;
  for (let depth = 0; cursor !== baseSha; depth += 1) {
    if (depth >= 32) throw new Error('Sandbox ancestry exceeds pilot bound.');
    const commit = await request(`git/commits/${cursor}`);
    commits.set(cursor, commit);
    const parents = field(commit, 'parents');
    if (!Array.isArray(parents) || parents.length !== 1)
      throw new Error('Sandbox base must be a linear ancestor.');
    cursor = sha(field(parents[0], 'sha'), 'parent');
  }
  const mergeBaseSha = baseSha;
  const tree = async (revision: string): Promise<Candidate[]> => {
    const commit =
      commits.get(revision) ?? (await request(`git/commits/${revision}`));
    const treeId = sha(field(commit, 'tree', 'sha'), 'tree');
    const payload = await request(`git/trees/${treeId}?recursive=1`);
    const items = field(payload, 'tree');
    if (
      field(payload, 'truncated') !== false ||
      !Array.isArray(items) ||
      items.length > 1000
    )
      throw new Error('Incomplete or oversized sandbox tree.');
    return items
      .filter((entry) => field(entry, 'type') !== 'tree')
      .map((entry) => {
        const path = field(entry, 'path');
        const mode = field(entry, 'mode');
        const size = field(entry, 'size');
        if (
          typeof path !== 'string' ||
          typeof mode !== 'string' ||
          !Number.isSafeInteger(size) ||
          (size as number) < 0
        )
          throw new Error('Malformed sandbox tree entry.');
        return {
          path,
          mode,
          oid: sha(field(entry, 'sha'), 'blob'),
          advertisedSize: size as number,
          revision,
        };
      });
  };
  let entries: Candidate[] | undefined;
  const current = async (): Promise<Candidate[]> => {
    entries ??= await tree(headSha);
    return entries;
  };
  return {
    repoId: repoId as number,
    baseRepoId: repoId as number,
    baseRefName,
    mergeBaseSha,
    headSha,
    fork: repoId !== headRepoId,
    currentHead: async () => {
      const current = await request(`pulls/${pr}`);
      return field(current, 'state') === 'open' &&
        field(current, 'locked') !== true &&
        field(current, 'head', 'sha') === headSha &&
        field(current, 'base', 'sha') === baseSha &&
        field(current, 'base', 'ref') === baseRefName &&
        field(current, 'base', 'repo', 'id') === repoId &&
        field(current, 'head', 'repo', 'id') === headRepoId
        ? headSha
        : '';
    },
    source: {
      entries: current,
      unchangedSince: async (prior) => {
        const before = await tree(sha(prior, 'prior head'));
        const after = await current();
        const byPath = new Map(before.map((entry) => [entry.path, entry]));
        return (
          before.length === after.length &&
          after.every((entry) => {
            const old = byPath.get(entry.path);
            return old?.oid === entry.oid && old.mode === entry.mode;
          })
        );
      },
      read: async (oid) => {
        const payload = await request(
          `git/blobs/${sha(oid, 'blob')}`,
          32 * 1024,
        );
        const content = field(payload, 'content');
        if (
          field(payload, 'encoding') !== 'base64' ||
          typeof content !== 'string'
        )
          throw new Error('Malformed sandbox blob.');
        return Buffer.from(content, 'base64');
      },
    },
  };
}
