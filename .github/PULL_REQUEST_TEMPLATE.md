<!--
Pick the section matching this PR and delete the others. Scenario PRs are reviewed
against docs/REVIEW-CHECKLIST.md top to bottom; any unchecked item without a written
disposition blocks the merge.
-->

## Scenario (new or changed)

- [ ] Dynamic gate (`validate --dynamic`) green on **every declared matrix cell**, CI run linked
- [ ] Hidden tests fail on the broken snapshot **for the invariant's reason** (REVIEW-CHECKLIST §C)
- [ ] **One alternative legitimate fix** demonstrated passing the hidden tests
- [ ] All patches regenerated via `scripts/gen-all-patches.mjs` (no hand-written patches)
- [ ] `user_request` leaks no mechanism keyword (REVIEW-CHECKLIST §B)
- [ ] README scenario index row added/updated
- [ ] New family → recipe note in docs/AUTHORING.md

## Harness / docs / CI

- [ ] `npm test` green (locally or `npm run docker:test`)
- [ ] `node bin/bench.mjs validate` (structural) green
- [ ] Behavior change covered by a unit test; docs updated wherever the contract is stated

## Agent evidence

- [ ] File added under `var/gate-reports/` named `agent-run-<agent-label>-<scenario>.json` (or produced via `bench run-all --out`)
- [ ] PR description states the agent CLI version, the pinned model id, and the date
- [ ] Verdicts are untouched run output — rerun, never hand-edit
- [ ] Regenerated score table (`bench report`) committed together with the evidence it summarizes
