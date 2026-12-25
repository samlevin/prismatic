import { describe, expect, it, vi } from 'vitest';
import { acquire, blobId } from './acquisition.ts';
import type { Candidate } from '../../fetch/lib/admission.ts';

function setup(
  files: Record<string, string> = { 'src/a.ts': 'export const x = 1;' },
) {
  const approved = new Map(
    Object.entries(files).map(([path, body]) => [path, body.split('\n')]),
  );
  const blobs = new Map(
    Object.values(files).map((body) => {
      const bytes = Buffer.from(body);
      return [blobId(bytes), bytes];
    }),
  );
  const entries: Candidate[] = Object.entries(files).map(([path, body]) => ({
    path,
    mode: '100644',
    revision: 'a'.repeat(40),
    oid: blobId(Buffer.from(body)),
    advertisedSize: Buffer.byteLength(body),
  }));
  const read = vi.fn(async (oid: string) => blobs.get(oid) as Buffer);
  return {
    approved,
    entries,
    read,
    port: {
      unchangedSince: async () => false,
      entries: async () => entries,
      read,
    },
  };
}

describe('bounded fixture-parity retrieval', () => {
  it('never reads excluded metadata entries', async () => {
    const s = setup({
      'src/a.ts': 'okay',
      'vendor/a.ts': 'do not read',
      'notes.md': 'do not read',
    });
    const result = await acquire(s.port, s.approved, []);
    expect([...result.sources]).toEqual([['src/a.ts', 'okay']]);
    expect(result.omitted).toBe(2);
    expect(s.read).toHaveBeenCalledTimes(1);
  });
  it.each([
    { path: '../a.ts' },
    { path: '.gitignore' },
    { mode: '120000' },
    { mode: '160000' },
    { oid: '0'.repeat(40) },
    { advertisedSize: 0 },
  ])(
    'fails before acquisition when metadata violates parity',
    async (change) => {
      const s = setup();
      Object.assign(s.entries[0] as object, change);
      await expect(acquire(s.port, s.approved, [])).rejects.toThrow();
      expect(s.read).not.toHaveBeenCalled();
    },
  );
  it('refuses missing, duplicate and unbounded trees', async () => {
    for (const mutate of [
      (s: ReturnType<typeof setup>) => s.entries.pop(),
      (s: ReturnType<typeof setup>) =>
        s.entries.push(s.entries[0] as Candidate),
      (s: ReturnType<typeof setup>) => {
        s.entries.push(
          ...Array<Candidate>(501).fill(s.entries[0] as Candidate),
        );
      },
    ]) {
      const s = setup();
      mutate(s);
      await expect(acquire(s.port, s.approved, [])).rejects.toThrow();
    }
  });
  it('verifies downloaded bytes against the approved object', async () => {
    const s = setup();
    s.read.mockResolvedValue(Buffer.from('bad'));
    await expect(acquire(s.port, s.approved, [])).rejects.toThrow(
      'Acquired blob',
    );
  });
  it.each([
    'binary\0data',
    'const password = "synthetic-password";',
    'version https://git-lfs.github.com/spec/v1\noid sha256:' +
      'a'.repeat(64) +
      '\nsize 2',
  ])('omits binary, credential-bearing and LFS files', async (body) => {
    const s = setup({ 'src/a.ts': body });
    expect(await acquire(s.port, s.approved, [])).toEqual({
      sources: new Map(),
      omitted: 1,
    });
  });
  it('enforces per-file and aggregate caps', async () => {
    const s = setup({
      'big.ts': 'x'.repeat(17000),
      'a.ts': 'x'.repeat(16000),
      'b.ts': 'y'.repeat(16000),
      'c.ts': 'z'.repeat(16000),
      'd.ts': 'w'.repeat(16000),
    });
    expect((await acquire(s.port, s.approved, [])).omitted).toBe(2);
  });
});
