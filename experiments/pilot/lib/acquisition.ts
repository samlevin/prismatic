import { createHash } from 'node:crypto';
import {
  normalizeRepoPath,
  assertNoNormalizationCollisions,
} from '../../../src/shared/path.ts';
import { boundedUtf8 } from '../../../src/shared/text.ts';
import { createSecretRedactor } from '../../../src/shared/redaction.ts';
import { planAdmission } from '../../fetch/lib/admission.ts';
import type { Candidate } from '../../fetch/lib/admission.ts';
import { probeContent } from '../../fetch/lib/probe.ts';

export interface SourcePort {
  entries(): Promise<readonly Candidate[]>;
  unchangedSince(headSha: string): Promise<boolean>;
  read(oid: string): Promise<Buffer>;
}

export function blobId(bytes: Uint8Array): string {
  return createHash('sha1')
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest('hex');
}

// Fixture parity is an allowlist: a sandbox may contain only the approved
// synthetic tree. Unknown paths and ignore rules stop before blob acquisition.
export async function acquire(
  port: SourcePort,
  approved: ReadonlyMap<string, readonly string[]>,
  secrets: readonly string[],
): Promise<{
  readonly sources: ReadonlyMap<string, string>;
  readonly omitted: number;
}> {
  const entries = await port.entries();
  if (entries.length > 500) throw new Error('Tree exceeds pilot limit.');
  assertNoNormalizationCollisions(entries.map((entry) => entry.path));
  const paths = new Set<string>();
  for (const entry of entries) {
    normalizeRepoPath(entry.path);
    const lines = approved.get(entry.path);
    if (
      paths.has(entry.path) ||
      lines === undefined ||
      !['100644', '100755'].includes(entry.mode)
    ) {
      throw new Error('Sandbox tree differs from the approved fixture.');
    }
    paths.add(entry.path);
    const bytes = Buffer.from(lines.join('\n'));
    if (entry.oid !== blobId(bytes) || entry.advertisedSize !== bytes.length) {
      throw new Error('Sandbox metadata differs from the approved fixture.');
    }
  }
  if (paths.size !== approved.size)
    throw new Error('Sandbox tree is incomplete.');
  const plan = planAdmission(entries, new Set(), {
    extensions: new Set(['.ts', '.js', '.py', '.go']),
    prohibitedDirectories: new Set([
      'vendor',
      'node_modules',
      'dist',
      'build',
      'generated',
      '.git',
    ]),
    maxBlobBytes: 16 * 1024,
    maxAggregateBytes: 48 * 1024,
  });
  const sources = new Map<string, string>();
  const redactor = createSecretRedactor(secrets);
  let omitted = plan.excluded.length;
  for (const entry of plan.admitted) {
    const bytes = await port.read(entry.oid);
    if (bytes.length !== entry.advertisedSize || blobId(bytes) !== entry.oid) {
      throw new Error('Acquired blob differs from its plan.');
    }
    if (probeContent(bytes).contentClass !== 'text') {
      omitted += 1;
      continue;
    }
    const source = boundedUtf8(bytes, 16 * 1024);
    // Credential-bearing files need scanner findings in the production path.
    // This pilot omits them entirely instead of submitting a masked defect.
    if (redactor.redactText(source) !== source) {
      omitted += 1;
      continue;
    }
    sources.set(entry.path, source);
  }
  return { sources, omitted };
}
