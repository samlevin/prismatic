import { describe, expect, it } from 'vitest';
import {
  applyDecision,
  decisionSchema,
  parseDecision,
  safeText,
} from './decision.ts';
import { lintStrictSchema } from '../../cache/lib/schema.ts';

const sources = new Map([['src/a.ts', 'first\nsecond']]);
const finding = {
  title: 'Missing guard',
  body: 'An empty input fails.',
  severity: 'high',
  evidence: { path: 'src/a.ts', line: 1 },
};
const raw = (changes = {}) =>
  JSON.stringify({
    findings: [finding],
    assessments: [],
    limitations: [],
    ...changes,
  });

describe('strict pilot decision', () => {
  it('uses the strict subset and validates evidence before deriving identities', () => {
    expect(lintStrictSchema(decisionSchema)).toEqual([]);
    const result = parseDecision(raw(), sources, [], []);
    expect(
      parseDecision(
        raw({ limitations: ['Coverage is bounded.'] }),
        sources,
        [],
        [],
      ).limitations,
    ).toEqual(['Coverage is bounded.']);
    expect(result.findings[0]?.id).toMatch(/^[a-f0-9]{64}$/);
    expect(applyDecision([], result)).toEqual(result.findings);
  });
  it.each([
    raw({ extra: true }),
    raw({ findings: null }),
    raw({
      findings: [{ ...finding, evidence: { path: 'vendor/a.ts', line: 1 } }],
    }),
    raw({
      findings: [{ ...finding, evidence: { path: 'src/a.ts', line: 3 } }],
    }),
    raw({ findings: [{ ...finding, title: 'x'.repeat(161) }] }),
    raw({ findings: [finding, finding] }),
    'bad json',
    ' '.repeat(65537),
    raw({
      assessments: [
        { id: 'unknown', status: 'fixed', evidence: finding.evidence },
      ],
    }),
  ])('rejects malformed or ungrounded output', (value) =>
    expect(() => parseDecision(value, sources, [], [])).toThrow(),
  );
  it.each([
    '@all',
    '<script>',
    'https://invalid.test',
    '[link](target)',
    '`source`',
    '',
    'x'.repeat(2001),
    'sk-' + 'x'.repeat(25),
  ])('refuses active or sensitive prose', (value) => {
    expect(() => safeText(value, [])).toThrow();
  });
  it('requires exactly one assessment of every known finding', () => {
    const prior = parseDecision(raw(), sources, [], []).findings;
    const id = prior[0]?.id;
    expect(() =>
      parseDecision(raw({ findings: [] }), sources, prior, []),
    ).toThrow('Missing assessment');
    const assessment = { id, status: 'fixed', evidence: finding.evidence };
    expect(() =>
      parseDecision(
        raw({ findings: [], assessments: [assessment, assessment] }),
        sources,
        prior,
        [],
      ),
    ).toThrow('duplicate');
    expect(() =>
      parseDecision(raw({ assessments: [assessment] }), sources, prior, []),
    ).toThrow('Duplicate finding');
    const decision = parseDecision(
      raw({ findings: [], assessments: [assessment] }),
      sources,
      prior,
      [],
    );
    expect(applyDecision(prior, decision)).toEqual([]);
    const persists = parseDecision(
      raw({
        findings: [],
        assessments: [{ ...assessment, status: 'uncertain' }],
      }),
      sources,
      prior,
      [],
    );
    expect(applyDecision(prior, persists)).toEqual(prior);
  });
});
