import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { main } from './main.ts';

const args = ['--history', 'go-page-window-off-by-one', '--round', '1'];
function io() {
  return { env: {}, fetch: vi.fn<typeof fetch>(), print: vi.fn() };
}

it('defaults to a source-free, mutation-free dry run with a bounded estimate', async () => {
  const ports = io();
  expect(await main(args, ports)).toBe(0);
  expect(ports.fetch).not.toHaveBeenCalled();
  expect(ports.print).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: 'dry-run',
      modelCalls: 0,
      githubWrites: 0,
      suggestedBudgetUsd: 1,
    }),
  );
  expect(JSON.stringify(ports.print.mock.calls)).not.toContain('func ');
});
it.each(
  [
    [],
    ['--history', 'unknown'],
    [...args, '--bad'],
    [...args, '--round', '2'],
    [...args, '--publish'],
    [...args, '--export-dir'],
    ['--history', '--publish'],
  ].map((input) => ({ input })),
)(
  'refuses invalid or incomplete invocations without leaking inputs',
  async ({ input }) => {
    const ports = io();
    expect(await main(input, ports)).toBe(1);
    expect(ports.print).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'blocked' }),
    );
  },
);
it('exports only approved synthetic files to a new private directory', async () => {
  const root = mkdtempSync(join(tmpdir(), 'prism-pilot-test-'));
  const directory = join(root, 'fixture');
  try {
    const ports = io();
    expect(await main([...args, '--export-dir', directory], ports)).toBe(0);
    expect(ports.print).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'exported' }),
    );
    expect(await main([...args, '--export-dir', directory], ports)).toBe(1);
    expect(
      readFileSync(join(directory, 'internal/page/page.go'), 'utf8'),
    ).toContain('package');
    expect(
      await main(
        [...args, '--export-dir', join(root, 'other'), '--publish'],
        ports,
      ),
    ).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it.each(
  [
    ['--budget-usd', '6'],
    ['--budget-usd', '0'],
    ['--interrupt', 'bad'],
  ].map((extra) => ({ extra })),
)('refuses invalid live controls', async ({ extra }) => {
  const ports = {
    ...io(),
    env: { GITHUB_TOKEN: 'synthetic', OPENAI_API_KEY: 'synthetic' },
  };
  expect(
    await main(
      [...args, '--publish', '--repo', 'test/sandbox', '--pr', '1', ...extra],
      ports,
    ),
  ).toBe(1);
  expect(ports.fetch).not.toHaveBeenCalled();
});
