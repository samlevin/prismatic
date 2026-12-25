import { sha256 } from '../../../src/shared/digest.ts';
import { createSecretRedactor } from '../../../src/shared/redaction.ts';
import { validate } from '../../cache/lib/schema.ts';
import type { JsonSchema } from '../../cache/lib/schema.ts';

const text = { type: 'string' };
const object = (properties: Record<string, JsonSchema>): JsonSchema => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
const evidence = object({ path: text, line: { type: 'integer', minimum: 1 } });

export const decisionSchema = object({
  findings: {
    type: 'array',
    maxItems: 20,
    items: object({
      title: text,
      body: text,
      severity: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] },
      evidence,
    }),
  },
  assessments: {
    type: 'array',
    maxItems: 20,
    items: object({
      id: text,
      status: { type: 'string', enum: ['fixed', 'persists', 'uncertain'] },
      evidence,
    }),
  },
  limitations: { type: 'array', maxItems: 20, items: text },
});

export interface PilotFinding {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly severity: 'low' | 'medium' | 'high' | 'critical';
  readonly evidence: { readonly path: string; readonly line: number };
}
export interface Decision {
  readonly findings: readonly PilotFinding[];
  readonly assessments: readonly {
    readonly id: string;
    readonly status: 'fixed' | 'persists' | 'uncertain';
    readonly evidence: { readonly path: string; readonly line: number };
  }[];
  readonly limitations: readonly string[];
}

// Reject active content rather than letting model prose create links or mentions.
export function safeText(value: string, secrets: readonly string[]): string {
  const masked = createSecretRedactor(secrets).redactText(value);
  if (
    masked.length === 0 ||
    masked.length > 2000 ||
    /[<>@`[\]\\]|\b(?:https?:|www\.)/i.test(masked)
  ) {
    throw new Error('Unsafe model text.');
  }
  return masked;
}

export function parseDecision(
  raw: string,
  sources: ReadonlyMap<string, string>,
  prior: readonly PilotFinding[],
  secrets: readonly string[],
): Decision {
  if (Buffer.byteLength(raw) > 64 * 1024)
    throw new Error('Response exceeds limit.');
  const value: unknown = JSON.parse(raw);
  if (validate(value, decisionSchema).length > 0)
    throw new Error('Invalid decision schema.');
  const decision = value as Omit<Decision, 'findings'> & {
    readonly findings: readonly Omit<PilotFinding, 'id'>[];
  };
  const checkEvidence = (item: PilotFinding['evidence']): void => {
    const source = sources.get(item.path);
    if (source === undefined || item.line > source.split('\n').length) {
      throw new Error('Evidence is outside acquired source.');
    }
  };
  const seen = new Set<string>();
  for (const assessment of decision.assessments) {
    if (
      !prior.some((finding) => finding.id === assessment.id) ||
      seen.has(assessment.id)
    ) {
      throw new Error('Unknown or duplicate assessment.');
    }
    seen.add(assessment.id);
    checkEvidence(assessment.evidence);
  }
  if (prior.some((finding) => !seen.has(finding.id)))
    throw new Error('Missing assessment.');
  const findings = decision.findings.map((finding) => {
    checkEvidence(finding.evidence);
    const title = safeText(finding.title, secrets);
    if (title.length > 160) throw new Error('Finding title exceeds limit.');
    const body = safeText(finding.body, secrets);
    const id = sha256(JSON.stringify([title, finding.evidence.path]));
    if (seen.has(id) || prior.some((item) => item.id === id))
      throw new Error('Duplicate finding.');
    seen.add(id);
    return { ...finding, title, body, id };
  });
  return {
    findings,
    assessments: decision.assessments,
    limitations: decision.limitations.map((item) => safeText(item, secrets)),
  };
}

export function applyDecision(
  prior: readonly PilotFinding[],
  decision: Decision,
): readonly PilotFinding[] {
  return [
    ...prior.filter((finding) =>
      decision.assessments.some(
        (item) => item.id === finding.id && item.status !== 'fixed',
      ),
    ),
    ...decision.findings,
  ];
}
