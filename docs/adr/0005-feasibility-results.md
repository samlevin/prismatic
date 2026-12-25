# ADR 0005: Thin pilot feasibility evidence

Status: proposed; live evidence incomplete

## Scope

The thin experiment in `experiments/pilot/` composes bounded synthetic-only acquisition, one strict-schema model request, response/evidence validation and the P0.10 authenticated publication journal. The [runbook](../../experiments/pilot/README.md) provides dry-run, fixture export, sandbox setup, publication, interruption, restart and fix-assessment commands. Production code cannot import the experiment.

## Evidence

The offline suite tests schema rejection, evidence bounds, unknown sandbox paths, object mismatches, binary/LFS/credential omissions, metadata-only ancestry, publisher identity, cumulative spend refusal, uncertain inference, same-head manual attempts, publication recovery and unchanged-tree exits. All ten pilot histories exercise the plumbing with neutral fake model responses. These runs establish no detection, precision, recall or live cost measurement. The source-free [baseline](../../evals/baseline-results.json) records the missing live evidence explicitly.

A real strict-schema call, sandbox publication, fork approval, Actions event-policy verification and live pilot scoring require a configured synthetic sandbox and provider credentials. Missing runs do not establish an application failure. A public sandbox's exact workflow must be permitted to receive `pull_request_target` by repository event policy before diagnosing its trigger.

## Contract questions

- The state spike's publication IDs are distinct from the pilot finding identities. Production lifecycle records need one stable finding identity across movement, omission and reordered response candidates.
- The pilot omits credential-bearing files. Production scanning must produce value-free deterministic findings and count the remaining source coverage correctly.
- A full strict-schema finding with syntactically valid evidence is still a model claim. Independent live labels must establish quality; neutral offline responses cannot substitute for them.
- Trusted dismissal processing, pending coverage obligations, coverage-ledger truncation and the complete R12-to-R13 history remain unproved by this experiment. The thirteen-round plumbing case proves bounded snapshot reuse with journal retention only.
- Unknown inference retains its whole reservation. A validated record resumes before acquisition and inference. Reconciliation across separate publishers and external runs still requires serialization and stale checks on all PR identity fields.
- The cache spike's price catalog needs current confirmation before spending. Cache age remains unknown until measured, and no cached-token assumption reduces the reservation.

## Decision

Keep P0.12 acceptance open until the live results and remaining lifecycle cases are recorded. Do not freeze the production contracts on the offline baseline. Reimplement accepted behavior in the production slices rather than importing this experiment.
