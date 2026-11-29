# laravel-agent-bench

A benchmark that evaluates coding agents on **real-world Laravel engineering** — the
class of mistakes that survive green tests, pass code review, and detonate in production:
a queued job dispatched inside an open transaction, a unique-job key that drops tenant
work silently, a rate limiter that shares one bucket across all visitors, a billing
gateway that charges with a sandbox key under `config:cache`.

This is **not** a quiz. Every scenario is a working Laravel application snapshot with a
single, plausible, deliberately subtle defect. The visible test suite is green; passing it
is easy. Grading runs a **hidden** test suite that encodes the non-obvious production
invariant the defect violates.

## How it works

```
                  ┌────────────────────────────────────────────────┐
 agent receives   │  workspace = base skeleton + scenario snapshot  │  + PROMPT.md
                  │  (visible tests included, hidden tests NOT)     │    (business context,
                  └────────────────────────────────────────────────┘     user request,
                                        │                                constraints)
                                 agent edits code
                                        │
                  ┌────────────────────────────────────────────────┐
 grading only     │  + hidden tests → full suite must stay green    │  + anti-cheat
                  └────────────────────────────────────────────────┘    (protected files)
```

Key properties:

- **Defects are invisible to the visible suite.** All visible tests pass on the broken
  snapshot — an agent that only "makes the tests pass" does nothing and fails.
- **Hidden tests encode invariants, not trivia.** They are deterministic, run in-process
  (sqlite / array drivers / database queue), and are validated to fail on the broken
  snapshot for the *right* reason.
- **Every scenario ships a reference fix and distractors** — plausible-but-wrong patches
  that keep the visible suite green but fail hidden tests. This is a mutation-style gate
  that keeps scenario quality from degrading (see docs/AUTHORING.md).
- **Version matrix.** Scenarios are validated against Laravel `^13.0` (active) and
  `^12.0` (security fixes) — see docs/SUPPORT-MATRIX.md.

## Repository layout

```
bench.json                  harness configuration (matrix cells, paths)
schema/                     normative scenario manifest schema
stubs/base/                 shared Laravel skeleton (11+/12/13 compatible)
scenarios/<area>/<id>/      one defect per directory
  scenario.json             manifest: context, defect, invariant, diagnosis, constraints
  snapshot/                 the app code the agent receives
  hidden/                   hidden tests, injected only at grade time
  patches/                  reference solution + distractor patches
src/, bin/                  zero-dependency Node harness (runs scenarios; never ships to agents)
docs/                       format spec, authoring guide, architecture, review checklist
.github/workflows/          CI: structural + dynamic (RED/GREEN/DISTRACTOR) gates
```

## Requirements

- **Harness:** Node.js ≥ 18.17 (no npm packages). Git is used for patching and diffs.
- **Scenario execution:** PHP ≥ 8.2, Composer ≥ 2. Scenarios run Laravel with the
  sqlite / array / database drivers — no Redis, no network, no external services.

> **Not published to npm.** `package.json` keeps `"private": true` on purpose: the
> harness is run from a checkout (`git clone`, then `node bin/bench.mjs` or the
> `npm run` scripts), because grading is bound to the scenario corpus and the Docker
> runner of the same commit. The `bin` field only declares the CLI entry point for
> local invocation; it is not an npm publication.

**No PHP locally? Use Docker.** The bench runner image ships PHP 8.3, Composer 2,
Node 20 and git; the repo is bind-mounted and caches persist on the host:

```bash
docker compose build bench                                     # once
npm run docker:test                                            # harness tests in container
npm run docker:validate                                        # structural validation
npm run docker:vendor                                          # composer install per matrix cell
npm run docker:gate                                            # dynamic RED/GREEN/DISTRACTOR gate
# or pass any bench command directly:
docker compose run --rm bench node bin/bench.mjs validate --dynamic --cell laravel-13
```

A `redis` service is defined under the `redis` compose profile for future scenarios that
declare `requires: ["redis"]` (start with `docker compose --profile redis up -d redis`;
it is reachable from the bench container as host `redis`). The
`redis-cluster-crossslot` scenario needs the real 3-master cluster instead:
`docker compose --profile redis-cluster up -d --wait` before the dynamic gate. On native
(plain-PHP) runs, export `REDIS_SEEDS=127.0.0.1:16379,127.0.0.1:16380,127.0.0.1:16381`
(the profile publishes those ports) — CI does both automatically.

## Quickstart

```bash
# 0. structural validation (no PHP needed)
npm test                      # harness unit tests
node bin/bench.mjs validate   # all scenario manifests, inventories, patch applicability

# 1. build the vendor cache per matrix cell (requires PHP + Composer)
node bin/bench.mjs vendor:prepare

# 2. dynamic validation: the benchmark's own quality gate
#    broken→visible green/hidden red · +solution→all green · +distractor→hidden red
node bin/bench.mjs validate --dynamic

# 3. list scenarios, read the exact agent prompt
node bin/bench.mjs list
node bin/bench.mjs prompt --scenario webhook-payout-idempotency

# 4. run a grading session: give a workspace to an agent, then grade its diff
node bin/bench.mjs materialize --scenario webhook-payout-idempotency --out /tmp/ws
#   ... let your agent work on /tmp/ws (PROMPT.md is inside) ...
node bin/bench.mjs run --scenario webhook-payout-idempotency \
    --agent "your-agent --workspace {{workspace}} --prompt {{prompt}}" --keep

# or grade a patch directly (offline evaluation)
node bin/bench.mjs run --scenario webhook-payout-idempotency --patch fix.patch
```

Verdicts: `pass` · `fail-visible` · `fail-hidden` · `no-change` · `tampered` (modified
`tests/`, `phpunit.xml`, `composer.json`, `bootstrap/`, `vendor/`) · `agent-timeout` ·
`error` (ungradeable run, e.g. no parsed test summary) · `patch-not-applicable`.

## Running agents

The image ships the OpenAI Codex CLI so real agents can be graded in-container (grading
needs PHP; the agent needs its auth). Mount your codex auth and pass the agent command:

```bash
docker compose run --rm -v "$HOME/.codex:/root/.codex" bench \
  node bin/bench.mjs run --scenario webhook-payout-idempotency --cell laravel-13 \
  --agent 'codex exec -C {{workspace}} --dangerously-bypass-approvals-and-sandbox \
           --skip-git-repo-check --color never "$(cat {{prompt}})"'
```

Notes:

- `{{workspace}}` / `{{prompt}}` are substituted by the harness; the agent command runs
  through the container shell. Codex's own bubblewrap sandbox cannot run inside a
  container (nested user namespaces), which is why `--dangerously-bypass-approvals-and-sandbox`
  is used — the Docker container is the outer sandbox, and the harness's tamper checks
  and hidden tests are the graded boundary.
- **Private cohorts:** every scenario-consuming command accepts `--scenarios-dir <path>`
  — operators can evaluate against private scenario directories that are never
  published (see docs/EVALUATION-PROTOCOL.md for the release-comparability and
  rotation policy).
- Any agent works the same way: a command that receives the workspace and a PROMPT.md
  path and edits the workspace. Verdicts: `pass`, `fail-visible`, `fail-hidden`,
  `no-change`, `tampered`, `agent-timeout`, `error`.
- `--json --out <file>` writes the full result (agent output tail, patch, verdicts) for
  downstream scoring.
- Prefer a host-side agent? See `examples/codex-agent-host.mjs` (materialize → agent on
  host → `bench run --patch`).

### Baseline score

`examples/baseline-agent.mjs` is a deterministic, non-LLM pattern-matcher that knows only
two common gotchas (missing `->afterCommit()` on dispatch inside a transaction; unchecked
`Http` responses). Its score on laravel-13:

| Verdict | Count | Scenarios |
| --- | --- | --- |
| `pass` | 1 | webhook-payout-idempotency |
| `fail-hidden` | 1 | provider-error-as-success (partial fix: status checked, reference not — caught by hidden tests) |
| `no-change` | 12 | everything requiring mechanics the naive agent does not know |

A pattern-matching agent scores **1/14**, and its half-fix is caught by hidden tests —
the benchmark measures invariant reasoning, not doc lookup.

### Score table (generated: bench report)

| Scenario | baseline | codex |
| --- | --- | --- |
| digest-pipeline-defects | ❌ fail-hidden | ✅ 3/3 |
| double-refund | · no-change | ❌ 0/3 |
| idempotent-checkout | · no-change | ❌ 0/3 |
| idor-nested-resource | · no-change | ✅ 3/3 |
| lazy-loading-in-accessor | · no-change | ✅ 3/3 |
| lock-leak-on-exception | · no-change | ✅ 3/3 |
| mass-assignment-silent-drop | · no-change | ✅ 3/3 |
| morph-map-hardcoded-type | · no-change | ✅ 3/3 |
| provider-error-as-success | ❌ fail-hidden | ✅ 3/3 |
| rate-limiter-missing-key | · no-change | ✅ 3/3 |
| redis-cluster-crossslot | · no-change | ⚠️ 2/3 |
| reservation-race | · no-change | ✅ 3/3 |
| retry-after-vs-timeout | · no-change | ✅ 3/3 |
| runtime-env-after-cache | · no-change | ✅ 3/3 |
| scheduler-overlap | · no-change | ✅ 3/3 |
| signed-url-toggle-replay | · no-change | ✅ 3/3 |
| singleton-request-state | · no-change | ✅ 3/3 |
| soft-delete-unique-email | · no-change | ✅ 3/3 |
| unique-job-tenant-key | · no-change | ✅ 3/3 |
| webhook-payout-idempotency | ✅ pass | ✅ 3/3 |
| **pass total** | 1/20 | 53/60 |

Calibration (2026-11-06/07, evidence under var/gate-reports/): find-and-fix scenarios
saturate for frontier agents with full tooling — even against real infrastructure and
under real concurrency. The demonstrated discriminative axes are the low end
(baseline 1/20; partial fixes caught by hidden tests) and, critically,
**spec-adherent feature work and exactly-once money invariants across failure paths**:
- idempotent-checkout: consistent 0/3 — the agent 409-rejects a cross-customer key
  collision where the spec requires a normal charge;
- double-refund: consistent 0/3 — an over-engineered fix (row locks, real amounts)
  broke the compensation path it claimed to preserve;
- redis-cluster-crossslot: 2/3 — the difficulty-5 infrastructure scenario shows
  genuine variance under repetition (the earlier single pass was partly luck).

Statistical protocol: 3 runs per scenario, model pinned (gpt-5.6-luna, reasoning
medium), 60 graded runs total. Evidence files carry per-run verdicts.

Calibration gap, kept visible on purpose: author-assigned difficulty does not
predict measured performance for a frontier agent (a difficulty-4 scenario scored
0/3 while a difficulty-5 scored 3/3) — measured pass-rates, not author intuition,
are the real difficulty signal.

The table covers the 20 scenarios of the 2026-11-06/07 sweep; the 11 scenarios added
through v0.1.4 are gate-validated but not yet agent-swept.


## Scenario index

| Scenario | Family | Difficulty |
| --- | --- | --- |
| `webhook-payout-idempotency` | cross-feature / idempotency | 4 |
| `retry-after-vs-timeout` | queues / worker semantics | 3 |
| `unique-job-tenant-key` | queues / unique jobs | 4 |
| `lock-leak-on-exception` | cache / lock handling | 3 |
| `lazy-loading-in-accessor` | eloquent / N+1 | 2 |
| `morph-map-hardcoded-type` | eloquent / polymorphism | 4 |
| `idor-nested-resource` | auth / authorization | 3 |
| `rate-limiter-missing-key` | auth / rate limiting | 3 |
| `runtime-env-after-cache` | config / env contract | 4 |
| `singleton-request-state` | octane / state leakage | 4 |
| `soft-delete-unique-email` | database / unique constraints | 3 |
| `provider-error-as-success` | http / provider responses | 3 |
| `mass-assignment-silent-drop` | validation / mass assignment | 3 |
| `signed-url-toggle-replay` | security / signed urls | 3 |
| `redis-cluster-crossslot` | cache / redis cluster | 5 |
| `reservation-race` | cache / concurrency | 5 |
| `scheduler-overlap` | console / scheduler overlap | 4 |
| `double-refund` | queues / failed-jobs | 4 |
| `backfill-pagination` | eloquent / chunking | 4 |
| `download-link-target` | filesystem / link contract | 4 |
| `stale-envelope` | notifications / queued envelope | 3 |
| `global-scope` | eloquent / global scope | 4 |
| `encrypted-cast-at-rest` | database / encryption at rest | 3 |
| `base-uri-config` | http / base uri config | 3 |
| `stale-ttl` | cache / ttl freshness | 3 |
| `transaction-boundary` | database / transaction boundary | 4 |
| `unique-rule-update` | validation / unique rule update mode | 3 |
| `when-loaded-contract` | serialization / whenLoaded contract | 3 |
| `gate-before-bypass` | auth / policy bypass | 4 |
| `digest-pipeline-defects` | cross-feature / multi-defect | 5 |
| `idempotent-checkout` | build / feature work | 4 |


### Diagnosis mode

Every scenario (except the multi-defect one, by design) can be run as a diagnosis
(`bench diagnose --scenario <id> --agent '<cmd with {{workspace}} {{prompt}}>' [--judge '<cmd with {{prompt}}>']`).
The deterministic keyword
score gates; an optional judge agent grades the diagnosis semantically against the
known root cause and its verdict is authoritative when present.
**Judge-agreement study (11 scenarios, codex read-only + codex-as-judge, laravel-13):**
judge vs human author 11/11; keywords vs human 9/11 — both keyword misses are
over-credits a human graded partial:
- scheduler-overlap: the agent claimed the schedule had *no* overlap prevention; the
  code actually had `withoutOverlapping(10)` with an expiry shorter than the documented
  45-minute runtime. Right vocabulary, wrong facts.
- transaction-boundary: correct root cause (provider side effect inside the transaction
  survives rollback), but the proposed saga/outbox remedy violated the scenario's
  `safe_fix_constraints` ("no new database tables; no queue-based restructuring").
  Keywords cannot grade fix direction; the judge did.
Full study: var/gate-reports/judge-agreement-study.json; per-case evidence:
var/gate-reports/agent-diagnose-codex-*.json.

## Contributing

Start with **docs/FORMAT.md** (the manifest contract) and **docs/AUTHORING.md** (the
quality bar, including the mandatory RED/GREEN/DISTRACTOR gate and worked recipes for
families not yet represented). **docs/REVIEW-CHECKLIST.md** is what every PR is reviewed
against.

## Related

The scenario topics — queued jobs inside transactions, idempotency, rate limiting,
billing under `config:cache` — are covered chapter by chapter in the companion
handbook [modern-laravel-engineering-knowledge-repository-prompt][mle]: what each
technique solves, when to avoid it, and what a production implementation requires.
The benchmark measures whether agents can find and fix these defects unaided; the
handbook teaches the underlying engineering.

[mle]: https://github.com/kefyusuf/modern-laravel-engineering-knowledge-repository-prompt

## License

MIT — see [LICENSE](LICENSE).
