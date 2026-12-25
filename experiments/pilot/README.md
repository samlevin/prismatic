# Thin sandbox pilot

This experiment reviews the checked-in synthetic pilot histories and publishes a status plus authenticated machine journal on a dedicated sandbox PR. It is excluded from the production build. Production modules cannot import experiments. A live run requires `GITHUB_TOKEN` and `OPENAI_API_KEY`; offline tests use no network. The default command makes no model call or GitHub mutation.

## Local checks

Use Node 24.22.0 or a compatible Node 24 release, then run from this repository:

```sh
npm ci
node experiments/pilot/main.ts --history go-page-window-off-by-one --round 1
npx vitest run experiments/pilot tests/security/pilot.test.ts
```

The dry run prints a content-free JSON plan with `modelCalls: 0`, `githubWrites: 0`, the worst-case reservation and a suggested $1 cumulative per-PR ceiling. The reservation covers 81,920 input tokens at the more expensive input/cache-write rate and 4,000 output tokens. Serialized requests are bounded to 80 KiB, which conservatively bounds the input token count. The catalog is the feasibility spike's §9.5 catalog, not independently verified current provider pricing. Confirm those rates before spending. A run with unknown completion or usage retains its full reservation across restarts. Failed validated responses with known usage settle their actual charge. There are no transport retries. The CLI accepts ceilings up to $5, matching the cache spike's documented evaluation budget.

## Dedicated sandbox

Use a private repository containing synthetic source only. Keep it separate from the product repository; the CLI refuses `samlevin/prismatic`. The repository owner needs to permit sandbox comments under the identity of the personal token. Do not put secrets, production source, or a workflow in the synthetic head tree. The pilot accepts only a linear history, at most 32 commits from the current base to head, and an exact match with the selected fixture revision. It rejects unknown files, ignore rules, symlinks and submodules before source acquisition.

These commands create a private sandbox using your authenticated GitHub CLI. They do not change the product repository. Set `PILOT_REPO` to the dedicated repository name selected for your account; do not use an existing production repository.

```sh
PILOT_OWNER="$(gh api user --jq .login)"
PILOT_REPO="$PILOT_OWNER/prismatic-pilot-sandbox"
PILOT_ROOT="$(mktemp -d)"
node experiments/pilot/main.ts --history go-page-window-off-by-one --round 1 --export-dir "$PILOT_ROOT/r1"
node experiments/pilot/main.ts --history go-page-window-off-by-one --round 2 --export-dir "$PILOT_ROOT/r2"
gh repo create "$PILOT_REPO" --private --description 'Synthetic Prismatic feasibility sandbox'
git init -b main "$PILOT_ROOT/repo"
git -C "$PILOT_ROOT/repo" commit --allow-empty -m 'test(pilot): establish empty base'
git -C "$PILOT_ROOT/repo" remote add origin "https://github.com/$PILOT_REPO.git"
git -C "$PILOT_ROOT/repo" push -u origin main
git -C "$PILOT_ROOT/repo" switch -c pilot-page
cp -R "$PILOT_ROOT/r1/." "$PILOT_ROOT/repo/"
git -C "$PILOT_ROOT/repo" add internal
git -C "$PILOT_ROOT/repo" commit -m 'test(pilot): add synthetic paging defect'
git -C "$PILOT_ROOT/repo" push -u origin pilot-page
gh api "repos/$PILOT_REPO/pulls" -f title='Synthetic paging pilot' -f head=pilot-page -f base=main -f body='Synthetic MIT-licensed P0.11a fixture.' --jq .number
```

The export directory must not exist. Export writes only fixture source, with private file permissions, and never executes it. Store the returned PR number in `PILOT_PR`. Run the remaining commands from the Prismatic experiment checkout, with `PILOT_ROOT`, `PILOT_REPO` and `PILOT_PR` still set.

## Run, interrupt and resume

Supply the provider key through your normal secret manager or a hidden terminal prompt. Never paste it into a command, chat, committed file, screenshot or CI artifact. In zsh:

```sh
read -rs 'OPENAI_API_KEY?OpenAI API key: '
export OPENAI_API_KEY
export GITHUB_TOKEN="$(gh auth token)"
PILOT_PR=1
node experiments/pilot/main.ts --history go-page-window-off-by-one --round 1 --repo "$PILOT_REPO" --pr "$PILOT_PR" --publish --budget-usd 1 --interrupt after-record-persisted
node experiments/pilot/main.ts --history go-page-window-off-by-one --round 1 --repo "$PILOT_REPO" --pr "$PILOT_PR" --publish --budget-usd 1
node experiments/pilot/main.ts --history go-page-window-off-by-one --round 1 --repo "$PILOT_REPO" --pr "$PILOT_PR" --publish --budget-usd 1
```

The interrupted command exits 1 after persisting the validated record. A successful restart reports `published`, `resumed: true` and `calls: 0`. A further replay reports `duplicate` and `calls: 0`. A model refusal, malformed response or missing usage may stop earlier; inspect the authenticated journal, retain its charges, and record that result rather than retrying automatically. Raw transport errors and model responses are never printed.

An explicit same-head manual attempt uses a new positive ID chosen by the operator. Reusing the ID resumes that attempt:

```sh
node experiments/pilot/main.ts --history go-page-window-off-by-one --round 1 --repo "$PILOT_REPO" --pr "$PILOT_PR" --publish --budget-usd 1 --attempt-id 2
```

Assess the fix by updating only the fixture's source:

```sh
cp -R "$PILOT_ROOT/r2/." "$PILOT_ROOT/repo/"
git -C "$PILOT_ROOT/repo" add internal
git -C "$PILOT_ROOT/repo" commit -m 'test(pilot): fix synthetic paging defect'
git -C "$PILOT_ROOT/repo" push
node experiments/pilot/main.ts --history go-page-window-off-by-one --round 2 --repo "$PILOT_REPO" --pr "$PILOT_PR" --publish --budget-usd 1
```

Push an empty commit and repeat the round-2 command to check the new-head, unchanged-tree exit. It must report `no-new-eligible-changes` with `calls: 0`.

## Fork and Actions evidence

A PR whose head repository differs from its base repository stops with `awaiting-approval`, before source reads, writes or inference. On an independently owned synthetic sandbox fork, run once without `--approve-fork`, then repeat with that flag from the trusted operator terminal. The flag is a CLI approval; a PR author cannot provide it through source, a label or a comment. The CLI's fork gate does not establish that an Actions approval route works.

The CLI does not install or trigger an Actions workflow. For a public sandbox, inspect the exact workflow file's repository Actions event policy and confirm that it permits `pull_request_target` before diagnosing a missing run. Record the workflow path, policy decision and observed event separately from CLI results. A private sandbox avoids the public-repository default event block, but still requires its own Actions permissions and fork policy. An Actions event check and an actual fork run remain separate live acceptance evidence. Keep any trusted workflow outside the synthetic head tree, for example in a separate orchestration repository.

## Evidence and limitations

Retain only aggregate results in `evals/baseline-results.json`: model/provider identity, fixture and round, finding and omission counts, latency, actual total cost including failures, cache counters and cache age when measured. Unknown values stay `null`. Offline neutral model responses test plumbing and support no detection-quality claim. The security suite covers injected source instructions, shell metacharacters, invalid evidence and active model prose. The lifecycle tests cover initial publication, fix assessment, restart, unchanged heads, manual attempts, unapproved forks, thirteen rounds and deleted-journal refusal.

The live runner publishes only a status and journal, without inline findings or progress comments. It does not implement trusted dismissal commands, pending coverage obligations, production incremental scope, or the complete R12-to-R13 release evaluation. Findings retain a pilot identity inside the record body; the reused state spike has separate publication IDs. A credential-bearing file is omitted entirely and counted as an omission. This pilot does not fabricate a scanner finding. All pilot cases need live review against the independent labels, including the dismissal and late-regression histories, before feasibility can be accepted. Cache age is currently reported as unknown. No production contract freeze or release gate is satisfied by the offline baseline.
