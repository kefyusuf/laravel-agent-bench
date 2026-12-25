# Evaluation protocol

How to run comparable evaluations, and how this benchmark stays meaningful as an
agent's training data ages.

## Release-based comparability

Scores are only comparable **within the same tag**. The scenario set, hidden tests and
distractors change between releases; a 17/20 on v0.1.1 and a 18/20 on v0.1.2 are not
comparable numbers. Always record the tag (or commit) next to every score.

A release tag **freezes the eval set**: the scenario index, hidden tests, distractors
and difficulty column at that tag are the cohort that tag's score tables describe.
Since the lock files under `stubs/locks/` were committed, the tag freezes the dependency
closure as well: each matrix cell installs from its lock, and a dynamic-gate report
records the Laravel and PHPUnit versions it ran against. Score tables up to v0.1.4
predate the lock files; the closures they ran on were resolved from the same constraints
on the day the vendor cache was built, and were not recorded.
The current frozen cohort is **v0.1.4** (31 scenarios). Every score table must state
its tag and its evidence directory; a table that cannot name both is not a result.

## Repeated runs

Single runs are anecdotal. The statistical protocol is `bench run-all --runs 3` (3 runs
per scenario) with the score table rendering pass-rates (`3/3`, `1/3`, `0/3`). Report
the pinned model id (`--model`) and the CLI version next to every table — evidence
files record them.

## Private cohorts (held-out scenarios)

Everything in `scenarios/` is public and may end up in an agent's training data. For
evaluations where that matters, the harness supports **operator-private scenario
directories**:

1. Keep a private clone of this repo (or a private directory) containing scenarios that
   are never published.
2. Point the harness at it — every scenario-consuming command accepts an override:

   ```bash
   docker compose run --rm bench \
     node bin/bench.mjs run-all --scenarios-dir /app/private-scenarios \
     --agent 'codex exec -C {{workspace}} ...'
   ```

   `validate`, `run-all`, `run`, `diagnose`, `materialize`, `prompt`, `list` and `report`
   accept the same flag.
3. The private scenarios use the same manifest schema, the same base skeleton and the
   same gate — nothing about the harness changes.

Rotation policy (recommended): publish each family first as a *scored public cohort*,
then author successors into the private cohort as the public set saturates. The
demonstrated saturation point for frontier agents is find-and-fix (17+ consecutive
passes); private cohorts should weight build and exactly-once invariant classes.

## Contamination statement

The public cohort is contaminated by design over time: everything under `scenarios/`
is published, and any scenario published before an agent's training cutoff may be in
that agent's training data. The bias direction is known — contamination inflates
pass-rates on affected scenarios. It cannot manufacture a pass on a mechanism the
model has not seen, and it does not change the *relative* comparison between agents
run on the same frozen set under the same protocol.

Standing mitigations:

- **Private cohorts** (`--scenarios-dir`, above) for any measurement where
  training-data exposure matters, with the rotation policy as the supply line.
- **Mechanism rotation**: a contaminated mechanism is retired from scoring and
  replaced by a successor scenario grading the same invariant on a different surface
  (the non-duplication rule in REVIEW-CHECKLIST §A cuts both ways).
- **Jump detection**: a pass-rate that rises materially for the same pinned model and
  CLI between identical-protocol sweeps is contamination evidence, not skill growth —
  report it alongside the number.

All numbers published in this repository are public-cohort numbers; read them as
upper bounds under unseen contamination. The contamination-free equivalent of any
table is a private-cohort rerun at the same tag with the same protocol.

## Judge calibration (diagnosis mode)

The diagnosis judge grades semantically against the known root cause; its calibration
is measured the same way benchmark scores are — against ground truth:

- Ground truth per scenario is `expected_diagnosis` (authored with the manifest).
- Current sample (codex-as-judge, 11 scenarios, pre-registered threshold met):
  judge-human agreement **11/11**, keyword-human agreement **9/11**. Both keyword
  misses are over-credits — a keyword passed a diagnosis a human graded partial:
  `scheduler-overlap` (the agent used the right vocabulary but factually misread
  the current code) and `transaction-boundary` (correct root cause, but the
  proposed saga/outbox remedy violated the scenario's `safe_fix_constraints`).
  Keywords never under-credited a correct diagnosis in this sample. Full study:
  `var/gate-reports/judge-agreement-study.json` with per-case evidence files.
- Known judge limitation: it shares model variance with the diagnosed agent when the
  same CLI/model is used for both roles, and diagnose mode does not yet pin a model
  (`run-all` does).

## Model diversity (adding a second agent)

All published sweeps so far use one CLI (codex). Cross-model results are the
strongest antidote to both model-specific leakage and single-vendor saturation
claims, and adding an agent requires no harness changes — an agent is just a
command that receives a workspace and a prompt file:

1. Install the second CLI into the bench image (`docker/Dockerfile`, next to
   `@openai/codex`) and rebuild, or mount it at run time.
2. Mount that agent's auth the same way codex's is mounted, under the home of the
   container's user — the bench container runs as `bench`, not as root
   (`-v "$HOME/.<agent>:/home/bench/.<agent>"`).
3. Run with the same template, e.g. for Claude Code:

   ```bash
   docker compose run --rm -v "$HOME/.claude:/home/bench/.claude" bench \
     node bin/bench.mjs run-all --runs 3 --model claude-code \
     --agent 'claude -p --dangerously-skip-permissions \
              --cwd {{workspace}} "$(cat {{prompt}})"'
   ```

4. Record the agent identity in evidence via `--model` (pinned and written into
   every run file) so score tables are attributable.

The gating rule is unchanged: evidence files are the audit trail; a sweep without
a committed `--out` report does not count.

## What we do not do

- No leaderboard. Public scores are self-reported runs; the gate evidence files make
  them auditable, but nothing stops an operator from misreporting. Trust requires the
  committed evidence files.
- No true held-out set in this repository — a public repository cannot hold data out
  from training. The private-cohort mechanism above is the honest substitute.
