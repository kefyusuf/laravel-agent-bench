# Security Policy

## What this repository is

laravel-agent-bench is a benchmark. The Laravel applications under `scenarios/` are
synthetic fixtures: the defects they contain are intentional, self-contained, and are
never deployed anywhere. **Do not report the intentional scenario defects as
vulnerabilities** — they are the measured subject of the benchmark, declared in each
`scenario.json` and documented in docs/AUTHORING.md.

## In scope

- **Grading integrity** — ways to subvert scoring from inside an agent-facing
  workspace: escaping the prompt firewall, evading the protected-file tamper checks
  (`tests/`, `phpunit.xml`, `composer.json`, `bootstrap/`, `vendor/`), obtaining the
  hidden tests, or earning a `pass` verdict without satisfying the invariant.
- **Secret hygiene** — any real credential, token, or reachable private endpoint in
  committed content (scenarios, stubs, or evidence under `var/gate-reports/`).
  Fixture credentials (`PAYRAIL_API_KEY`, `sandbox-key`, `.test` e-mail domains) are
  fictional by design.
- **Runner surface** — `bin/bench.mjs`, `src/`, `scripts/`, and the Docker bench
  image / compose files, to the extent that a scenario fixture or an agent command
  can escape the container or escalate inside it.

## Out of scope

- Intentional scenario defects (see above).
- Upstream Laravel/framework findings — report those to the framework.
- Benchmark methodology, scoring, or difficulty disputes — open a "Verdict dispute"
  issue or a PR with rerun evidence instead (see CONTRIBUTING.md).

## How to report

Use GitHub's **private vulnerability reporting** ("Report a vulnerability" under this
repository's Security tab). Do not open a public issue for anything in scope.

Include: a minimal reproduction (scenario id, exact command, commit hash), the
affected surface (`bin/`, `src/`, a scenario directory, compose), and your assessment
of the impact.

## Supported versions

Security fixes target the latest release line (RELEASE-NOTES.md); `main` is the
development line and may carry in-flight changes.
