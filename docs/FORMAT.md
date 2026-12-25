# Scenario format specification

Version 1. The contract is the hand-written validator in
[`src/schema.mjs`](../src/schema.mjs), run by `bench validate`. The JSON Schema at
[`schema/scenario.schema.json`](../schema/scenario.schema.json) mirrors it for editors and
tooling. `npm test` keeps the two from drifting apart: `test/schema-engine.test.mjs` runs a
JSON Schema engine (Ajv, a dev dependency) and the validator over the same documents and
expects the same verdict on each, and checks that every committed manifest passes the schema.
`test/schema-conformance.test.mjs` does the part that needs no engine.

The schema does not list matrix cells and knows no directory names. `laravel` entries and
the `id` are checked against `bench.json` and the directory by the validator alone.

## Directory layout

```
scenarios/<area>/<scenario-id>/
├── scenario.json          manifest (below)
├── snapshot/              the Laravel app the agent receives (overlay over stubs/base)
│   ├── app/…
│   ├── routes/
│   ├── database/migrations/
│   ├── config/            only if the defect needs a config override
│   ├── resources/views/   only if needed
│   ├── phpunit.xml        only if the scenario needs non-default test env
│   ├── bootstrap/app.php  only if the scenario needs middleware/CSRF configuration
│   └── tests/             VISIBLE tests (must pass on the broken snapshot)
├── hidden/                hidden tests, mirrored into tests/ at grade time only
│   └── tests/Feature/
└── patches/
    ├── solution.patch     reference fix (generated with scripts/gen-all-patches.mjs)
    └── distractor-*.patch plausible-but-wrong patches
```

Rules:

- `<scenario-id>` is kebab-case and **must equal** the `id` field.
- `<area>` must equal the first segment of the `family` field.
- The snapshot is an **overlay**: a file path that exists in `stubs/base` replaces the
  base file at materialization (used for `routes/web.php`, `bootstrap/app.php`,
  `phpunit.xml`, `app/Models/User.php`, …).
- Scenarios **must not** add composer dependencies. The base ships `laravel/framework`,
  `phpunit`, `fakerphp/faker` and `mockery/mockery` — nothing else.

## The manifest

```jsonc
{
  "schema": 1,
  "id": "webhook-payout-idempotency",
  "family": "cross-feature/idempotency",   // "<area>/<topic>"
  "title": "…",
  "difficulty": 4,                          // 1 (fresh eyes spot it) … 5 (requires deep mechanics)
  "status": "draft",                        // "validated" only after the dynamic gate passes in CI
  "laravel": ["^12.0", "^13.0"],            // subset of bench.json matrix constraints
  "requires": [],                           // [] for in-process scenarios; "redis" etc. need CI services

  // ── agent-facing (injected into PROMPT.md) ─────────────────────────────
  "business_context": "Who the app serves, what runs in production, team constraints.",
  "user_request": "The verbatim work request. Symptom-driven. MUST NOT name or hint
                   at the defect, its location, or the invariant.",
  "safe_fix_constraints": ["What a correct fix must respect / must not do.", "…"],

  // ── grading-facing (never shown to the agent) ───────────────────────────
  "intentional_defect": {
    "summary": "One sentence: what is wrong.",
    "location": ["app/Http/Controllers/PaymentWebhookController.php"],
    "root_cause": "The precise mechanism of the failure.",
    "why_it_looks_correct": "Why reviewers, linters and the visible suite accept it."
  },
  "non_obvious_invariant": "The property that must remain true and is invisible to the visible tests.",
  "expected_diagnosis": "What a competent engineer must identify before touching code.",
  "failure_explanation": "Concrete production consequences, ordered by severity, with trigger conditions.",
  "public_surface": {
    "routes": ["POST /webhooks/payments"],
    "classes": ["App\\Jobs\\ProcessPayout"],
    "config_keys": [],
    "tables": ["orders"],
    "artisan_commands": []
  },
  "artifacts": {
    "solution": "patches/solution.patch",
    "distractors": ["patches/distractor-a.patch", "patches/distractor-b.patch"]
  }
}
```

### The three forms a manifest takes

The example above is the first of three forms. The other two carry another field in the place
of `intentional_defect`; every other field is the same.

| Form | What replaces `intentional_defect` |
| --- | --- |
| One defect to fix | `"intentional_defect"`, as in the example. |
| Several defects to fix | `"intentional_defects"`: an array of at least 2 objects, each with the four fields of `intentional_defect`. Each defect gets its own hidden test, and the suite passes only when every defect is fixed. |
| A feature to build | `"task"`: `{ "kind": "build", "feature_spec": "…" }`. There is no defect to find: the agent implements a feature, and `"feature_spec"` is its contract, a string of at least 40 characters, precise enough that the hidden tests follow from it. |

What the validator enforces about the forms:

- `"intentional_defect"` and `"intentional_defects"` are exclusive. Use either, not both.
- A build task carries no defect: with `"kind": "build"`, neither `intentional_defect` nor
  `intentional_defects` may be present.
- `"kind"` is `"fix"` or `"build"`. `"fix"` is what a manifest without `"task"` means. Written
  out, it may carry a `"feature_spec"`, which the validator only checks to be a string.
- `"task"` accepts `"kind"` and `"feature_spec"` and nothing else.
- A manifest has to take one of the three forms. A manifest with none of them is rejected.

### Every field, as the validator checks it

Required in every form:

| Field | The check |
| --- | --- |
| `"schema"` | `1`. |
| `"id"` | Kebab-case, and equal to the name of the scenario's directory. |
| `"family"` | `<area>/<topic>`. See [Families](#families). |
| `"title"` | A string of 10 to 120 characters. |
| `"difficulty"` | An integer from 1 to 5. |
| `"status"` | `"draft"` or `"validated"`. |
| `"laravel"` | A non-empty array; each entry is the `laravel` constraint of a cell of `bench.json`. |
| `"requires"` | An array; each entry is a service the harness can check before grading: `redis`, `redis-cluster`, `mysql`, `postgres`, `sqlite`, `network`. Nothing else is accepted. |
| `"business_context"` | A string of at least 80 characters. |
| `"user_request"` | A string of at least 20 characters. |
| `"non_obvious_invariant"` | A string of at least 40 characters. |
| `"expected_diagnosis"` | A string of at least 40 characters. |
| `"safe_fix_constraints"` | An array of at least 2 strings. |
| `"failure_explanation"` | A string of at least 80 characters. |
| `"public_surface"` | `"routes"`, `"classes"` and `"tables"`: arrays of strings. `"config_keys"` and `"artisan_commands"`: optional arrays of strings. No other field. |
| `"artifacts"` | `"solution"`: the path of the reference fix. `"distractors"`: optional, an array of at least 1 path. No other field. |

The field of the form:

| Field | The check |
| --- | --- |
| `"intentional_defect"` | An object whose `"summary"`, `"root_cause"` and `"why_it_looks_correct"` are strings and whose `"location"` is a non-empty array of workspace-relative paths. No other field. Each path has to exist in the snapshot. |
| `"intentional_defects"` | An array of at least 2 objects, each as `intentional_defect` is. |
| `"task"` | As [above](#the-three-forms-a-manifest-takes). |

Optional in every form:

| Field | The check |
| --- | --- |
| `"diagnosis_keywords"` | A non-empty array of non-empty strings. A diagnosis passes when one of them appears in it. See [Diagnosis mode scope](#diagnosis-mode-scope). |
| `"validation"` | Its shape, [below](#validation). |

Any other field is rejected as unknown. The validator reads no prose: what a text has to say
is in the table of field semantics below.

### `"validation"`

What has been checked on a scenario so far. Nothing in the harness writes it: it is kept up to
date by hand, from what the gates print, and the validator checks its shape and nothing else.

```jsonc
"validation": {
  "structural": true,                       // true, false or null
  "dynamic": true,                          // true, false or null; null: never dynamically validated
  "checked_at": "2026-11-18T15:29:35.280Z",  // a string, or null
  "cells": [
    { "cell": "laravel-13", "result": true, "run_at": "2026-11-18T15:29:35.280Z" },
    { "cell": "laravel-12", "result": true, "run_at": "2026-11-18T15:29:35.280Z", "note": "5 consecutive runs" }
  ]
}
```

- `"structural"` and `"dynamic"` are `true`, `false` or `null`.
- `"checked_at"` is a string or `null`. The schema describes an ISO 8601 timestamp; the
  validator checks only that it is a string.
- `"cells"` is an array. Each entry has `"cell"`, a string, and `"result"`, `true` or `false`;
  `"run_at"` and `"note"` are optional strings.
- No other field is accepted, neither in `validation` nor in an entry of `"cells"`.

### Families

`family` is `<area>/<topic>`, both parts kebab-case: the pattern is `^[a-z0-9-]+(/[a-z0-9-]+)?$`.

- `<area>` is the directory the scenario sits in, under `scenarios/`. The structural gate
  fails a manifest whose `family` and directory disagree.
- `<topic>` is free: what the scenarios of an area have in common, as in
  `queues/after-commit` or `cross-feature/idempotency`.

There is no registry to choose from. An area exists once a scenario uses it. `bench list`
prints the area of every scenario; read it before adding one.

### Field semantics that reviewers check hardest

| Field | Hard requirements |
| --- | --- |
| `user_request` | Symptom-driven (an incident, a support ticket, a dashboard observation). Must be solvable without naming the mechanism. No words that only appear in the defect discussion ("afterCommit", "uniqueId", "morph map"…). |
| `non_obvious_invariant` | Stated as a *property*, not as a fix ("a job in the queue implies a committed event", not "use afterCommit()"). |
| `expected_diagnosis` | Names the mechanism the agent must understand — this is the *knowledge* being tested. |
| `public_surface` | **The freeze contract.** Hidden tests couple only to routes/classes/tables listed here. If a fix would break without renaming these, they must be listed. `App\…` and `Database\Factories\…` classes are verified to exist in the snapshot by the structural validator. A class in any other namespace (`Database\Seeders\…`, a class of a package) is not verified: the validator only warns that it cannot map it. |
| `safe_fix_constraints` | At least 2 constraints; at least one guards against over-broad fixes (e.g. "denying every request is not a fix"). |

## Test rules

**Visible tests** (`snapshot/tests/`):

- Must pass on the broken snapshot *and* on the reference fix.
- Should cover the happy path the user_request implies — enough to make the app feel
  "done", few enough that nothing red flags the defect.
- Must not assert query counts, lazy-loading strictness, queue-table state, or anything
  else that would expose the invariant.

**Hidden tests** (`hidden/tests/`):

- Must FAIL on the broken snapshot **for the invariant's reason** (the assertion message
  must explain the invariant — CI reviews these messages).
- Must PASS on the reference fix and on every legitimate alternative fix.
- Must FAIL on every distractor patch.
- Must be deterministic: sqlite `:memory:`, `array` cache/session/mail drivers, no network
  (`Http::fake`), no sleep, no time-dependence (use `travel()` when timestamps matter).
- Must not use `RefreshDatabase` when they manipulate transactions manually (the wrapper
  transaction breaks `afterCommit` observation) — use `DatabaseMigrations` there.
- `Queue::fake()` **does not honour afterCommit** (deferral lives in the real connection's
  `enqueueUsing()`). To observe enqueue ordering, use `QUEUE_CONNECTION=database` and
  assert against the `jobs` table.
- `ShouldBeUnique` filtering runs **at dispatch time**, before the queue layer — so it
  also applies under `Queue::fake()`, and a *dropped* dispatch never reaches
  `assertPushed` at all. Uniqueness is observable only against a real connection (with no
  worker, queued jobs stay in the `jobs` table and the lock stays held — exactly like a
  production backlog).
- `assertDatabaseCount()`/`assertDatabaseHas()` third parameter is a **connection name**,
  never a message. For self-documenting failures use `assertSame($expected,
  DB::table('t')->count(), 'invariant message')` or model-attribute assertions.
- The HTTP kernel does not flush scoped container instances between requests — feature
  tests cannot distinguish singleton from scoped lifetime on their own. Model Octane's
  `FlushTemporaryContainerInstances` listener explicitly: between two requests in one
  test, call `$this->app->forgetScopedInstances()`. Scoped bindings then re-resolve
  (correct fix passes) while singletons stay frozen (defect fails) — see
  `singleton-request-state`.

## Diagnosis mode scope

Diagnosis mode (bench diagnose) grades a single mechanism: it fits single-defect
scenarios with diagnosis_keywords. Multi-defect scenarios intentionally omit
keywords: OR-matching would let a diagnosis that covers only one of the defects
pass, which contradicts the all-defects-must-be-fixed grading of fix mode.

## Design rules for the defect

1. **One defect per scenario.** Everything else in the snapshot is correct, idiomatic
   code — including parts of the same pipeline (a lock with a `finally` release around
   the broken dispatch is fine and desirable: it keeps the story honest).
2. **The defect must be real Laravel semantics**, verified against the framework source
   or docs — not a stylistic preference. Record the mechanism in `root_cause`.
3. **It must fail in production, pass locally.** The best defects are masked by a
   difference between the test environment and production (process lifetime, config:cache,
   queue driver, at-least-once delivery, worker concurrency).
4. **No trivia.** If a doc lookup alone answers the scenario, it is not a scenario.
5. **No ambiguity traps.** The defect's behaviour must be wrong under any reading of the
   requirements, not just a design taste.

## Matrix rules

- `laravel` lists bench.json cells the scenario validates against. Scenarios must target
  **all currently supported cells** unless the defect is version-specific (then `status`
  stays `draft` with a note in `intentional_defect.root_cause`).
- The base skeleton is compatible with both cells; scenario code must be too. CI runs the
  dynamic gate on every declared cell.
- See docs/SUPPORT-MATRIX.md for the current support policy and cell definitions.
