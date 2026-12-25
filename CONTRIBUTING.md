# Contributing

Thanks for considering a contribution. This benchmark holds agents to a high bar —
this document explains how to keep it there.

## The golden rule

**Every scenario must survive its own mutation-style gate.** A broken snapshot whose
visible tests pass, hidden tests that fail for the invariant's reason, a reference fix
that turns them green, and distractors (plausible-but-wrong patches) that stay visibly
green but fail hidden. CI runs this gate on every PR; a PR that flips any row fails.

Read in this order before opening a PR:

1. [docs/FORMAT.md](docs/FORMAT.md) — the manifest contract
2. [docs/AUTHORING.md](docs/AUTHORING.md) — the quality bar, determinism rules, recipes
3. [docs/REVIEW-CHECKLIST.md](docs/REVIEW-CHECKLIST.md) — what reviewers check

## Submitting a scenario

```bash
# author it under scenarios/<area>/<id>/ (see FORMAT.md), then:
npm install                                      # once per checkout: the dev dependencies the tests use
npm test                                         # harness tests (or: npm run docker:test)
npm run lint                                     # ESLint: the recommended rules and the code style
node bin/bench.mjs validate                      # structural (no PHP needed)
npm run docker:vendor                            # once per machine: installs each cell from its lock file
docker compose --profile redis up -d --wait redis
docker compose --profile redis-cluster up -d --wait redis-1 redis-2 redis-3 redis-cluster-init
npm run docker:gate                              # dynamic gate, both matrix cells
```

The two Redis services come first because two scenarios declare a service in `requires`, and
the gate fails a scenario whose service is missing.

Open the PR with:

- the dynamic-gate CI run attached (all declared cells green),
- **one alternative legitimate fix** demonstrated passing the hidden tests (guards
  against over-fitted hidden tests),
- the REVIEW-CHECKLIST items confirmed.

A scenario lands with `status: "validated"` only after the gate has passed on every
declared matrix cell.

## The harness's own dependencies

`src/` and `bin/` import nothing outside Node. Keep it that way: a checkout runs the harness
without an install.

Development tools are `devDependencies`, each pinned to one exact version and recorded in
`package-lock.json`. `npm install` once, then `npm test`; CI runs `npm ci`. To add or move
one, change the version in `package.json`, run `npm install`, and commit both files.
Dependabot opens a PR when a newer release is out.

## Code style

`npm run lint` runs ESLint with the recommended rules and nineteen rules on quotes,
indentation and spacing, the style the code already had; CI runs it on every PR.
`.editorconfig` says the same for editors. There is no formatter: the layout stays the
authors', long lines included. `npm run test:coverage` runs the tests again and prints
line and branch coverage per file; CI prints it once, on Node 24.

## Updating dependencies

Nothing in a scenario workspace is resolved at install time. Each matrix cell installs
from the lock file committed under `stubs/locks/<cell>/`, so a checkout and its release
tag run against the same Laravel and PHPUnit releases.

```bash
docker compose run --rm bench node bin/bench.mjs vendor:lock     # or --cell <id>
docker compose --profile redis up -d --wait redis
docker compose --profile redis-cluster up -d --wait redis-1 redis-2 redis-3 redis-cluster-init
npm run docker:gate                                               # the gate on the new closure
```

Commit the whole diff under `stubs/locks/`: it is the dependency bump the PR is reviewed
on. Name the Laravel and PHPUnit versions each cell moves between, and attach the
dynamic-gate CI run. Do not edit a lock by hand. CI runs `vendor:prepare`, which refuses
a cell whose lock is missing, was generated from another `composer.json`, or does not
satisfy it.

## Submitting agent results

Agent evidence is data, not code — submit it as PRs adding files under `var/gate-reports/`:

- run the agent yourself against a materialized workspace (see README "Running agents"),
- name each file `agent-run-<agent>-<scenario>.json`, with `<agent>` as one word: the label
  is the first word of the name after `agent-run-`. `bench run --json --out <file>` writes
  such a file; `bench run-all --json` prints the same array to stdout,
- include the agent CLI version, the pinned model id, and the date in the PR description,
- do not hand-edit verdicts; rerun instead.

`bench report` reads those files and no others: it prints the score table, or writes it with
`--out <file>`. `bench run-all --out <dir>` writes `<scenario>.run<k>.json` and
`<scenario>.json` into a directory, names the report does not read. The README's table is
pasted there by hand, between its `bench-report` markers, and a test fails when it differs
from what `bench report` prints. Commit the table and the evidence it summarises together.

## Multi-defect, build, and concurrency scenarios

These classes have extra rules — read the dedicated sections in
[docs/AUTHORING.md](docs/AUTHORING.md) before authoring them:

- multi-defect: every defect gets its own hidden test; partial-fix distractors are the
  expected distractor shape;
- build: `task.feature_spec` must be precise enough that hidden tests are the contract,
  not the author's taste;
- concurrency: probabilistic race tests are not gate-eligible — verify atomicity
  deterministically (see the commandstats technique in AUTHORING.md).

## What gets rejected fastest

- a defect a linter or a doc lookup would catch (trivia),
- a `user_request` that leaks the mechanism (keyword-overlap check in review),
- hidden tests that a legitimate alternative fix would fail,
- probabilistic hidden tests,
- hand-written patches (regenerate from `scripts/gen-all-patches.mjs`).

## License

By contributing, you agree that your contributions are licensed under the MIT License.
