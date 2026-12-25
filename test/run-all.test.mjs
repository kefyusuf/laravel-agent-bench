import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { makeGradeFixture } from './helpers.grade-fixture.mjs';
import { runAll } from '../src/run-all.mjs';

let fx;

beforeEach(() => {
  fx = makeGradeFixture();
});

afterEach(() => {
  fx.cleanup();
});

/** runAll reports progress on stdout; capture it so that it stays out of the test runner's output. */
function runCapturing(options) {
  const lines = [];
  const write = process.stdout.write;
  process.stdout.write = (chunk) => {
    lines.push(...String(chunk).split('\n').filter(Boolean));
    return true;
  };
  try {
    return { result: runAll(options), lines };
  } finally {
    process.stdout.write = write;
  }
}

function runQuietly(options) {
  return runCapturing(options).result;
}

/** Built for the fixture of the test at hand: `fx` is set in beforeEach, so a command built at load would name nothing. */
const noopAgent = () => `node "${fx.agents.noop}"`;

test('runAll grades each scenario the requested number of times and writes per-run files plus an aggregate', () => {
  const outDir = path.join(fx.root, 'out');

  const { results, passed } = runQuietly({
    cfg: fx.cfg,
    scenariosDir: path.join(fx.root, 'scenarios'),
    agentCmd: noopAgent(),
    cell: fx.cell,
    workspacesRoot: fx.workspacesRoot,
    outDir,
    runs: 2,
    model: 'pinned-model',
  });

  assert.deepEqual(results.map((r) => [r.run, r.verdict]), [[1, 'no-change'], [2, 'no-change']]);
  // the agent ran and did nothing. A no-change is that verdict also when the agent command
  // failed, so the exit code is what tells the two apart.
  assert.deepEqual(results.map((r) => r.agent?.code), [0, 0]);
  assert.equal(passed, 0);
  assert.deepEqual(readdirSync(outDir).sort(), ['grade-scenario.json', 'grade-scenario.run1.json', 'grade-scenario.run2.json']);
  assert.deepEqual(JSON.parse(readFileSync(path.join(outDir, 'grade-scenario.json'), 'utf8')), {
    scenario: 'grade-scenario',
    cell: 'fixture',
    model: 'pinned-model',
    runs: 2,
    verdicts: [{ run: 1, verdict: 'no-change' }, { run: 2, verdict: 'no-change' }],
    passRate: '0/2',
  });
});

test('runAll skips scenarios that do not declare the matrix cell', () => {
  const outDir = path.join(fx.root, 'out');

  const { results, passed } = runQuietly({
    cfg: fx.cfg,
    scenariosDir: path.join(fx.root, 'scenarios'),
    agentCmd: noopAgent(),
    cell: { ...fx.cell, laravel: '^12.0' },
    workspacesRoot: fx.workspacesRoot,
    outDir,
    runs: 1,
  });

  assert.deepEqual(results, []);
  assert.equal(passed, 0);
  assert.deepEqual(readdirSync(outDir), []);
});

// `only` filters. An id that names nothing selects nothing here; the command that was given
// the id by a user refuses it first (test/cli.test.mjs).
test('runAll takes `only` as a filter: one id selects that scenario, an id that names nothing selects nothing', () => {
  const outDir = path.join(fx.root, 'out');
  const base = {
    cfg: fx.cfg,
    scenariosDir: path.join(fx.root, 'scenarios'),
    agentCmd: noopAgent(),
    cell: fx.cell,
    workspacesRoot: fx.workspacesRoot,
    outDir,
    runs: 1,
  };

  assert.equal(runQuietly({ ...base, only: 'grade-scenario' }).results.length, 1);
  assert.deepEqual(runQuietly({ ...base, only: 'does-not-exist' }).results, []);
});

test('runAll keeps a failed service check apart from a graded run', () => {
  const manifestPath = path.join(fx.scenDir, 'scenario.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.requires = ['redis'];
  writeFileSync(manifestPath, JSON.stringify(manifest));

  const missing = {
    ok: false,
    checks: [],
    problems: ['redis: redis:6379 is not reachable (Connection refused)'],
    error: 'requires "redis" is not satisfied: redis: redis:6379 is not reachable (Connection refused)',
  };
  const outDir = path.join(fx.root, 'out');
  const { result, lines } = runCapturing({
    cfg: fx.cfg,
    scenariosDir: path.join(fx.root, 'scenarios'),
    agentCmd: noopAgent(),
    cell: fx.cell,
    workspacesRoot: fx.workspacesRoot,
    outDir,
    runs: 2,
    preflight: () => missing,
  });

  assert.deepEqual(result.results.map((r) => r.verdict), ['error', 'error']);
  assert.equal(result.passed, 0);
  assert.equal(result.errored, 2);
  assert.deepEqual(JSON.parse(readFileSync(path.join(outDir, 'grade-scenario.json'), 'utf8')), {
    scenario: 'grade-scenario',
    cell: 'fixture',
    model: 'agent default',
    runs: 2,
    verdicts: [
      { run: 1, verdict: 'error', error: missing.error },
      { run: 2, verdict: 'error', error: missing.error },
    ],
    passRate: '0/2',
  });
  const summary = lines.findIndex((l) => l.startsWith('0/2 pass'));
  assert.ok(summary >= 0, lines.join('\n'));
  assert.equal(lines[summary], '0/2 pass, 2 errors grade-scenario');
  assert.equal(lines[summary + 1], `      error: ${missing.error}`);
});

test('runAll passes the service check through to every run', () => {
  const passed = { ok: true, checks: [], problems: [] };
  const seen = [];
  const { result } = runCapturing({
    cfg: fx.cfg,
    scenariosDir: path.join(fx.root, 'scenarios'),
    agentCmd: noopAgent(),
    cell: fx.cell,
    workspacesRoot: fx.workspacesRoot,
    outDir: path.join(fx.root, 'out'),
    runs: 2,
    preflight: (requires) => {
      seen.push(requires);
      return passed;
    },
  });

  assert.deepEqual(seen, [[], []]);
  assert.deepEqual(result.results.map((r) => r.preflight), [null, null]);
});
