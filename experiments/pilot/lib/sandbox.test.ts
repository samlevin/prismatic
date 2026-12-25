import { describe, expect, it, vi } from 'vitest';
import { sandbox } from './sandbox.ts';

const head = 'a'.repeat(40),
  base = 'b'.repeat(40),
  tree = 'c'.repeat(40),
  oid = 'd'.repeat(40);
const entry = {
  path: 'src/a.ts',
  mode: '100644',
  type: 'blob',
  sha: oid,
  size: 2,
};
const pull = {
  state: 'open',
  locked: false,
  head: { sha: head, repo: { id: 1 } },
  base: { sha: base, ref: 'main', repo: { id: 1 } },
};
const payloads: Record<string, unknown> = {
  'pulls/1': pull,
  [`git/commits/${head}`]: { parents: [{ sha: base }], tree: { sha: tree } },
  [`git/commits/${base}`]: { parents: [], tree: { sha: tree } },
  [`git/trees/${tree}?recursive=1`]: {
    truncated: false,
    tree: [{ path: 'src', type: 'tree' }, entry],
  },
  [`git/blobs/${oid}`]: {
    encoding: 'base64',
    content: Buffer.from('ok').toString('base64'),
  },
};
function fake(overrides: Record<string, unknown> = {}) {
  return vi.fn<typeof fetch>(async (url, init) => {
    expect(init?.redirect).toBe('error');
    const path = String(url).replace(
      'https://api.github.com/repos/test/sandbox/',
      '',
    );
    expect(path).not.toContain('compare/');
    return new Response(JSON.stringify({ ...payloads, ...overrides }[path]));
  });
}

describe('sandbox metadata adapter', () => {
  it('reads bounded metadata, checks linear ancestry and fetches only requested blobs', async () => {
    const fetcher = fake();
    const result = await sandbox('test/sandbox', 1, 'synthetic', fetcher);
    expect(result).toMatchObject({
      repoId: 1,
      baseRepoId: 1,
      headSha: head,
      mergeBaseSha: base,
      fork: false,
    });
    expect(await result.source.entries()).toEqual([
      {
        path: 'src/a.ts',
        mode: '100644',
        oid,
        advertisedSize: 2,
        revision: head,
      },
    ]);
    expect(await result.source.entries()).toHaveLength(1);
    expect(await result.currentHead()).toBe(head);
    expect(await result.source.read(oid)).toEqual(Buffer.from('ok'));
    expect(await result.source.unchangedSince(base)).toBe(true);
  });
  it.each(['samlevin/prismatic', 'test/../private', 'https://invalid.test'])(
    'refuses unsafe or product targets',
    async (repo) => {
      const fetcher = fake();
      await expect(sandbox(repo, 1, 'synthetic', fetcher)).rejects.toThrow(
        'dedicated',
      );
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
  it('requires positive PR identities and refuses closed, locked or malformed PRs', async () => {
    await expect(
      sandbox('test/sandbox', 0, 'synthetic', fake()),
    ).rejects.toThrow();
    for (const change of [
      { state: 'closed' },
      { locked: true },
      { base: { sha: base } },
      { head: { sha: 'invalid' } },
    ]) {
      await expect(
        sandbox(
          'test/sandbox',
          1,
          'synthetic',
          fake({ 'pulls/1': { ...pull, ...change } }),
        ),
      ).rejects.toThrow();
    }
  });
  it('refuses unavailable, oversized, malformed or truncated responses', async () => {
    await expect(
      sandbox(
        'test/sandbox',
        1,
        'synthetic',
        async () => new Response('', { status: 403 }),
      ),
    ).rejects.toThrow('API failed');
    await expect(
      sandbox(
        'test/sandbox',
        1,
        'synthetic',
        async () => new Response('x'.repeat(2 * 1024 * 1024 + 1)),
      ),
    ).rejects.toThrow('limit');
    for (const body of [
      { truncated: true, tree: [] },
      { truncated: false, tree: [null] },
      { truncated: false, tree: Array(1001).fill(entry) },
    ]) {
      const result = await sandbox(
        'test/sandbox',
        1,
        'synthetic',
        fake({ [`git/trees/${tree}?recursive=1`]: body }),
      );
      await expect(result.source.entries()).rejects.toThrow();
    }
  });
  it('detects changed trees and refuses malformed blobs', async () => {
    const priorTree = 'e'.repeat(40);
    const result = await sandbox(
      'test/sandbox',
      1,
      'synthetic',
      fake({
        [`git/commits/${base}`]: { tree: { sha: priorTree } },
        [`git/trees/${priorTree}?recursive=1`]: {
          truncated: false,
          tree: [{ ...entry, sha: 'f'.repeat(40) }],
        },
        [`git/blobs/${oid}`]: { encoding: 'utf8', content: 'bad' },
      }),
    );
    expect(await result.source.unchangedSince(base)).toBe(false);
    await expect(result.source.read(oid)).rejects.toThrow(
      'Malformed sandbox blob',
    );
  });
  it('refuses merges and ancestry beyond its fixed bound', async () => {
    await expect(
      sandbox(
        'test/sandbox',
        1,
        'synthetic',
        fake({ [`git/commits/${head}`]: { parents: [] } }),
      ),
    ).rejects.toThrow('linear ancestor');
    await expect(
      sandbox(
        'test/sandbox',
        1,
        'synthetic',
        fake({ [`git/commits/${head}`]: { parents: [{ sha: head }] } }),
      ),
    ).rejects.toThrow('bound');
  });
});

it('stops publication when the sandbox base or open state changes', async () => {
  let moved = false;
  const fetcher = fake();
  const result = await sandbox(
    'test/sandbox',
    1,
    'synthetic',
    async (url, init) => {
      if (moved && String(url).endsWith('pulls/1'))
        return new Response(JSON.stringify({ ...pull, locked: true }));
      return fetcher(url, init);
    },
  );
  moved = true;
  expect(await result.currentHead()).toBe('');
});
