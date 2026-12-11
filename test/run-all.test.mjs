import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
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

/** runAll reports progress on stdout; keep it out of the test runner's output. */
function runQuietly(options) {
  const write = process.stdout.write;
  process.stdout.write = () => true;
  try {
    return runAll(options);
  } finally {
    process.stdout.write = write;
  }
}

const noopAgent = `node "${fx?.agents?.noop}"`;

test('runAll grades each scenario the requested number of times and writes per-run files plus an aggregate', () => {
  const outDir = path.join(fx.root, 'out');

  const { results, passed } = runQuietly({
    cfg: fx.cfg,
    scenariosDir: path.join(fx.root, 'scenarios'),
    agentCmd: noopAgent,
    cell: fx.cell,
    workspacesRoot: fx.workspacesRoot,
    outDir,
    runs: 2,
    model: 'pinned-model',
  });

  assert.deepEqual(results.map((r) => [r.run, r.verdict]), [[1, 'no-change'], [2, 'no-change']]);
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
    agentCmd: noopAgent,
    cell: { ...fx.cell, laravel: '^12.0' },
    workspacesRoot: fx.workspacesRoot,
    outDir,
    runs: 1,
  });

  assert.deepEqual(results, []);
  assert.equal(passed, 0);
  assert.deepEqual(readdirSync(outDir), []);
});

test('runAll limits the sweep to one scenario id and ignores an id that does not exist', () => {
  const outDir = path.join(fx.root, 'out');
  const base = {
    cfg: fx.cfg,
    scenariosDir: path.join(fx.root, 'scenarios'),
    agentCmd: noopAgent,
    cell: fx.cell,
    workspacesRoot: fx.workspacesRoot,
    outDir,
    runs: 1,
  };

  assert.equal(runQuietly({ ...base, only: 'grade-scenario' }).results.length, 1);
  assert.deepEqual(runQuietly({ ...base, only: 'does-not-exist' }).results, []);
});
