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
  (sqlite / array drivers / database queue) except for the two Redis scenarios, which CI
  runs against real Redis services, and are validated to fail on the broken snapshot for
  the *right* reason.
- **Every scenario ships a reference fix and distractors** — plausible-but-wrong patches
  that keep the visible suite green but fail hidden tests. This is a mutation-style gate
  that keeps scenario quality from degrading (see docs/AUTHORING.md).
- **Version matrix.** Scenarios are validated against Laravel `^13.0` (active) and
  `^12.0` (security fixes) — see docs/SUPPORT-MATRIX.md.

## Repository layout

```
bench.json                  harness configuration (matrix cells, paths)
schema/                     scenario manifest schema (mirror of src/schema.mjs)
stubs/base/                 shared Laravel skeleton (12/13 compatible; see docs/SUPPORT-MATRIX.md)
scenarios/<area>/<id>/      one scenario per directory
  scenario.json             manifest: context, defect, invariant, diagnosis, constraints
  snapshot/                 the app code the agent receives
  hidden/                   hidden tests, injected only at grade time
  patches/                  reference solution + distractor patches
stubs/locks/<cell>/         composer.json + composer.lock: the dependencies a cell installs from
src/, bin/                  zero-dependency Node harness (runs scenarios; never ships to agents)
docs/                       format spec, authoring guide, architecture, review checklist
.github/workflows/          CI: structural + dynamic (RED/GREEN/DISTRACTOR) gates
```

## Requirements

- **Harness:** Node.js ≥ 22.13 on the 22 line, or 24 and later, and npm. The harness alone
  runs on any Node 22; 22.13 is where ESLint, which `npm run lint` runs, starts on that line.
  The harness itself imports no npm package; the tests
  use a few dev dependencies, installed with `npm install` once per checkout. `.nvmrc` has
  the Node version CI uses. Git is used for patching and diffs.
- **Scenario execution:** PHP ≥ 8.2, Composer ≥ 2. Scenarios run Laravel with the
  sqlite / array / database drivers. Two scenarios (`redis-cluster-crossslot`,
  `reservation-race`) additionally need the Redis services below and the `redis` PHP
  extension.

> **Not published to npm.** `package.json` keeps `"private": true` on purpose: the
> harness is run from a checkout (`git clone`, then `node bin/bench.mjs` or the
> `npm run` scripts), because grading is bound to the scenario corpus and the Docker
> runner of the same commit. The `bin` field only declares the CLI entry point for
> local invocation; it is not an npm publication.

**No PHP locally? Use Docker.** The bench runner image ships PHP 8.3, Composer 2,
Node 24 and git; the repo is bind-mounted and caches persist on the host:

```bash
docker compose build bench                                     # once
npm run docker:test                                            # harness tests in container
npm run docker:validate                                        # structural validation
npm run docker:vendor                                          # composer install per matrix cell
docker compose --profile redis up -d --wait redis              # two scenarios require a Redis service
docker compose --profile redis-cluster up -d --wait redis-1 redis-2 redis-3 redis-cluster-init
npm run docker:gate                                            # dynamic RED/GREEN/DISTRACTOR gate
# or pass any bench command directly:
docker compose run --rm bench node bin/bench.mjs validate --dynamic --cell laravel-13
```

Two scenarios declare a service in `requires`, and the dynamic gate fails them when it is
missing, so the two Redis services are started before the gate. A `redis` service is defined
under the `redis` compose profile for scenarios that declare `requires: ["redis"]` — today
`reservation-race` (start with `docker compose --profile redis up -d --wait redis`; it is
reachable from the bench container as host `redis`). The `redis-cluster-crossslot` scenario
needs the real 3-master cluster instead:
`docker compose --profile redis-cluster up -d --wait redis-1 redis-2 redis-3 redis-cluster-init`.
The services are named because `bench` is in no profile: an `up` without a service list starts
it too, and it exits at once. On native (plain-PHP) runs, export
`REDIS_SEEDS=127.0.0.1:16379,127.0.0.1:16380,127.0.0.1:16381` (the profile publishes those
ports) — CI does both automatically.

## Quickstart

```bash
# 0. structural validation (no PHP needed)
npm install                   # once per checkout: the dev dependencies the tests use
npm test                      # harness unit tests
node bin/bench.mjs validate   # all scenario manifests, inventories, patch applicability

# 1. build the vendor cache per matrix cell (requires PHP + Composer); installs exactly
#    what stubs/locks/<cell>/composer.lock pins and refuses a missing or stale lock
node bin/bench.mjs vendor:prepare

# 2. dynamic validation: the benchmark's own quality gate
#    broken→visible green/hidden red · +solution→all green · +distractor→hidden red
#    two scenarios require a Redis service: start them first, see "Services a scenario can require"
node bin/bench.mjs validate --dynamic
#    add --json --out <file> to keep the per-scenario gate report as JSON (CI uploads one per cell)
node bin/bench.mjs validate --dynamic --json --out dynamic-report.json

# 3. list scenarios, read the exact agent prompt (`bench --help` shows every command and flag)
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
`error` (nothing was graded: a service the scenario requires is missing, or the workspace has
no phpunit in it) · `patch-not-applicable`. A test summary that does not parse is a failed
fix, `fail-visible` or `fail-hidden`, not an `error`.

## Services a scenario can require

Most scenarios need nothing beyond PHP: sqlite in memory, the `array` cache and session
drivers. Two declare a service in `requires`: `reservation-race` (`redis`) and
`redis-cluster-crossslot` (`redis-cluster`). Before anything is graded, `bench run`,
`bench run-all` and `bench validate --dynamic` check every declared service with the same
PHP that runs the tests. A failed check ends the run as `error` with the reason, so it is
never counted as a failed fix, and the agent is not started. The dynamic gate reports the
check as its first step, `preflight`.

| `requires` | Checked before grading | Start it with compose | Outside compose |
| --- | --- | --- | --- |
| `redis` | the `redis` PHP extension; `PING` answered on `REDIS_RACE_HOST` (default `redis:6379`) | `docker compose --profile redis up -d --wait redis` | `REDIS_RACE_HOST=127.0.0.1:16382` |
| `redis-cluster` | the `redis` PHP extension; every seed in `REDIS_SEEDS` (default `redis-1:6379,redis-2:6379,redis-3:6379`) reports `cluster_state:ok` | `docker compose --profile redis-cluster up -d --wait redis-1 redis-2 redis-3 redis-cluster-init` | `REDIS_SEEDS=127.0.0.1:16379,127.0.0.1:16380,127.0.0.1:16381` |
| `mysql` | the `pdo_mysql` PHP extension | not provided; no scenario uses it | |
| `postgres` | the `pdo_pgsql` PHP extension | not provided; no scenario uses it | |
| `sqlite` | the `pdo_sqlite` PHP extension | nothing to start | |
| `network` | nothing: scenarios in this repository must not need it | | |

A `requires` value that is not in this table is rejected by `bench validate`. The checks
send no credentials: against a Redis that asks for a password, `redis` reports the
server's answer to `PING` instead of `+PONG`. For `mysql` and `postgres` only the extension
is checked; where the server runs is left to the first scenario that needs one.

### Environment variables

| Variable | Read by | Default |
| --- | --- | --- |
| `BENCH_PHP` | the PHPUnit runner and the service checks: the PHP binary they start | `php` |
| `BENCH_COMPOSER` | `bench vendor:lock` and `bench vendor:prepare`: the Composer command; it may carry arguments | `composer` |
| `REDIS_RACE_HOST` | the `redis` service check, and the tests of the scenario that needs it | `redis:6379` |
| `REDIS_SEEDS` | the `redis-cluster` service check, and the tests of the scenario that needs it | `redis-1:6379,redis-2:6379,redis-3:6379` |

The compose file sets the first two for the bench image, where both binaries are on `PATH`.
Outside compose, point the two Redis variables at the published ports, as the table above
shows.

## Locked dependencies

Each matrix cell installs from a committed lock file. `stubs/locks/<cell>/composer.json` is
the manifest the cell renders to, and the `composer.lock` beside it is all that
`bench vendor:prepare` installs: nothing is resolved when a vendor cache is built, so a
checkout and its release tag run against the same Laravel and PHPUnit releases. A
dynamic-gate report records the versions it ran against under `dependencies`.

To move to newer releases:

```bash
docker compose run --rm bench node bin/bench.mjs vendor:lock     # or --cell <id>
docker compose --profile redis up -d --wait redis
docker compose --profile redis-cluster up -d --wait redis-1 redis-2 redis-3 redis-cluster-init
npm run docker:gate                                               # the gate on the new closure
```

Commit the whole diff under `stubs/locks/`: that diff is the dependency bump under
review. Do not edit a lock by hand. `bench vendor:prepare` refuses a cell whose lock is
missing, was generated from another `composer.json`, or does not satisfy it.

## Running agents

The image ships the OpenAI Codex CLI so real agents can be graded in-container (grading
needs PHP; the agent needs its auth). Mount your codex credential and pass the agent
command. The container runs as the unprivileged user `bench`, so the CLI's state
directory is `/home/bench/.codex`:

```bash
docker compose run --rm -v "$HOME/.codex/auth.json:/home/bench/.codex/auth.json" bench \
  node bin/bench.mjs run --scenario webhook-payout-idempotency --cell laravel-13 \
  --agent 'codex exec -C {{workspace}} --dangerously-bypass-approvals-and-sandbox \
           --skip-git-repo-check --color never "$(cat {{prompt}})"'
```

Mounting the whole `~/.codex` directory instead works on Linux, where the files keep their
owner and the container can be run as that owner (`BENCH_UID`, `BENCH_GID`, below). On
Docker Desktop for Windows, a file with a private ACL, `config.toml` among them, is
root-only inside the container; mount `auth.json` alone and pass settings on the command
line.

The cell needs its vendor cache before an agent is started: `npm run docker:vendor`, once
per machine. Without it a workspace holds no phpunit, so nothing in it can be graded, and
`bench run` and `bench run-all` end the run as `error` instead of recording a failed fix.

Notes:

- `{{workspace}}` / `{{prompt}}` are substituted by the harness; the agent command runs
  through the container shell. Codex's own bubblewrap sandbox cannot run inside a
  container (nested user namespaces), which is why `--dangerously-bypass-approvals-and-sandbox`
  is used — the Docker container is the outer sandbox, and the harness's tamper checks
  and hidden tests are the graded boundary.
- **Private cohorts:** every scenario-consuming command (`list`, `prompt`, `materialize`,
  `validate`, `run`, `run-all`, `diagnose`, `report`) accepts `--scenarios-dir <path>`
  — operators can evaluate against private scenario directories that are never
  published (see docs/EVALUATION-PROTOCOL.md for the release-comparability and
  rotation policy).
- Any agent works the same way: a command that receives the workspace and a PROMPT.md
  path and edits the workspace. Verdicts: `pass`, `fail-visible`, `fail-hidden`,
  `no-change`, `tampered`, `agent-timeout`, `error`, `patch-not-applicable`.
- `--json --out <file>` writes the full result (agent output tail, patch, verdicts) for
  downstream scoring.
- Prefer a host-side agent? See `examples/codex-agent-host.mjs` (materialize → agent on
  host → `bench run --patch`).

### The runner image

`docker/Dockerfile` builds on images pinned by digest (`php`, `composer`, `node`), with the
tag beside each digest. The Redis images in `docker-compose.yml` are pinned the same way.
What is installed on top of the base images is pinned by build argument:
`PECL_REDIS_VERSION` and `CODEX_VERSION`. To move any of them, look the new digest or
version up, replace it together with its tag, rebuild and run the gate:

```bash
docker buildx imagetools inspect php:8.3-cli-bookworm --format '{{.Manifest.Digest}}'
```

The harness runs in the container as the unprivileged user `bench`, uid and gid 1000 by
default, and compose starts the service as the same ids. On Linux, build and run as your
own ids so that the checkout stays writable and a mounted credential stays readable.
Compose reads the ids at build time and again on every `docker compose run`, and so on
every `npm run docker:*`. Export them, rather than passing them to the build alone:

```bash
export BENCH_UID=$(id -u) BENCH_GID=$(id -g)
docker compose build bench
```

Without them, a checkout owned by another user is read-only in the container, and
`npm run docker:test` stops with `EACCES: permission denied, mkdir '/app/node_modules'`.

A named volume that predates the unprivileged user is owned by root. Hand it over once:

```bash
docker compose run --rm --user root bench chown -R bench:bench /app/var /tmp/composer-cache
```

A Redis service is healthy only once it can do its job: `redis` once it answers `ping`,
each cluster node once the cluster reports `ok`. `docker compose up --wait` therefore
returns only when the service is usable.

`test/docker-pins.test.mjs` fails when an image reference loses its digest, an installed
version loses its pin, the `USER` instruction goes missing, or a Redis healthcheck stops
guarding usability.

### Baseline score

`examples/baseline-agent.mjs` is a deterministic, non-LLM pattern-matcher that knows only
two common gotchas (missing `->afterCommit()` on dispatch inside a transaction; unchecked
`Http` responses). Its score on laravel-13:

| Verdict | Count | Scenarios |
| --- | --- | --- |
| `pass` | 1 | webhook-payout-idempotency |
| `fail-hidden` | 2 | provider-error-as-success (partial fix: status checked, reference not); digest-pipeline-defects (one of three defects addressed) |
| `no-change` | 17 | everything requiring mechanics the naive agent does not know |

A pattern-matching agent scores **1/20**, and both of its partial fixes are caught by
hidden tests — the benchmark measures invariant reasoning, not doc lookup.

### Score table (generated: bench report)

<!-- bench-report:start -->
| Scenario | difficulty | baseline | codex |
| --- | --- | --- | --- |
| backfill-pagination | 4 | — | ✅ 3/3 |
| base-uri-config | 3 | — | ✅ 3/3 |
| digest-pipeline-defects | 5 | ❌ fail-hidden | ✅ 3/3 |
| double-refund | 4 | · no-change | ❌ 0/3 |
| download-link-target | 4 | — | ✅ 3/3 |
| encrypted-cast-at-rest | 3 | — | ✅ 3/3 |
| gate-before-bypass | 4 | — | ✅ 3/3 |
| global-scope | 4 | — | ✅ 3/3 |
| idempotent-checkout | 4 | · no-change | ❌ 0/3 |
| idor-nested-resource | 3 | · no-change | ✅ 3/3 |
| lazy-loading-in-accessor | 2 | · no-change | ✅ 3/3 |
| lock-leak-on-exception | 3 | · no-change | ✅ 3/3 |
| mass-assignment-silent-drop | 3 | · no-change | ✅ 3/3 |
| morph-map-hardcoded-type | 4 | · no-change | ✅ 3/3 |
| provider-error-as-success | 3 | ❌ fail-hidden | ✅ 3/3 |
| rate-limiter-missing-key | 3 | · no-change | ✅ 3/3 |
| redis-cluster-crossslot | 5 | · no-change | ⚠️ 2/3 |
| reservation-race | 5 | · no-change | ✅ 3/3 |
| retry-after-vs-timeout | 3 | · no-change | ✅ 3/3 |
| runtime-env-after-cache | 4 | · no-change | ✅ 3/3 |
| scheduler-overlap | 4 | · no-change | ✅ 3/3 |
| signed-url-toggle-replay | 3 | · no-change | ✅ 3/3 |
| singleton-request-state | 4 | · no-change | ✅ 3/3 |
| soft-delete-unique-email | 3 | · no-change | ✅ 3/3 |
| stale-envelope | 3 | — | ⚠️ 1/3 |
| stale-ttl | 3 | — | ✅ 3/3 |
| transaction-boundary | 4 | — | ❌ 0/3 |
| unique-job-tenant-key | 4 | · no-change | ✅ 3/3 |
| unique-rule-update | 3 | — | ✅ 3/3 |
| webhook-payout-idempotency | 4 | ✅ pass | ✅ 3/3 |
| when-loaded-contract | 3 | — | ❌ 0/3 |
| **pass total** |  | 1/20 | 78/93 |
<!-- bench-report:end -->

Calibration (sweeps 2026-11-06/07 over the first 20 scenarios and 2026-11-29 completing
the 31-scenario cohort; evidence under var/gate-reports/): find-and-fix scenarios
saturate for frontier agents with full tooling — even against real infrastructure and
under real concurrency. The demonstrated discriminative axes are the low end
(baseline 1/20; partial fixes caught by hidden tests) and, critically, invariants
where the correct diagnosis still admits several wrong fix shapes:
- idempotent-checkout: consistent 0/3 — the agent 409-rejects a cross-customer key
  collision where the spec requires a normal charge;
- double-refund: consistent 0/3 — an over-engineered fix (row locks, real amounts)
  broke the compensation path it claimed to preserve;
- transaction-boundary: consistent 0/3 — correct diagnosis (provider side effect
  inside the transaction), but the invented compensation (delete the committed order
  when the provider call fails) violates the drift contract: the hidden suite encodes
  both drift directions and requires the order to persist as `pending` for
  reconciliation;
- when-loaded-contract: consistent 0/3 — the agent gates the key with `whenLoaded()`
  but keeps the flat string value; the hidden contract requires the nested
  `customer.name` shape, so the include-path assertion fails while the visible suite
  stays green.

Genuine variance under repetition: redis-cluster-crossslot (2/3) and stale-envelope
(1/3 — fixes that drop the dispatch-time scalar but also drop the Customer model from
the queued envelope fail the carries-the-model assertion; `SerializesModels` exists
precisely so the model travels and re-fetches at send time).

Statistical protocol: 3 runs per scenario, model pinned (gpt-5.6-luna, reasoning
medium), 93 graded runs total. Evidence files carry per-run verdicts.

Calibration gap, kept visible on purpose: author-assigned difficulty does not
predict measured performance for a frontier agent (a difficulty-4 scenario scored
0/3 while a difficulty-5 scored 3/3) — measured pass-rates, not author intuition,
are the real difficulty signal.

The table covers the full 31-scenario v0.1.4 cohort under the statistical protocol;
the baseline agent was run on the first 20 scenarios only (`—` = not run).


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

A scenario can be run as a diagnosis when its manifest has `diagnosis_keywords`, which 22 of the 31 have today.
The other nine, the multi-defect one among them, end as `error` before the agent is started. The command is
(`bench diagnose --scenario <id> --agent '<cmd with {{workspace}} {{prompt}}>' [--judge '<cmd with {{prompt}}>']`).
The deterministic keyword
score gates; an optional judge agent grades the diagnosis semantically against the
known root cause and its verdict is authoritative when present. The verdict is
`diagnosis-pass`, `diagnosis-partial` (with a judge) or `diagnosis-miss`.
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
