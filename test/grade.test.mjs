import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runGrade } from '../src/grade.mjs';
import { makeGradeFixture } from './helpers.grade-fixture.mjs';

let fx;

beforeEach(() => {
  fx = makeGradeFixture();
  process.env.BENCH_PHP = 'node';
});

afterEach(() => {
  delete process.env.BENCH_PHP;
  delete process.env.FAKE_FAIL;
  fx.cleanup();
});

test('patch mode: reference fix grades as pass', () => {
  const r = runGrade({
    cfg: fx.cfg,
    scenario: fx.scenario,
    cell: fx.cell,
    workspacesRoot: fx.workspacesRoot,
    patchFile: path.join(fx.scenDir, 'patches', 'solution.patch'),
  });
  assert.equal(r.verdict, 'pass');
  assert.equal(r.visible.tests, 1);
  assert.equal(r.hidden.tests, 2);
});

test('patch mode: failing hidden suite grades as fail-hidden', () => {
  process.env.FAKE_FAIL = 'hidden';
  const r = runGrade({
    cfg: fx.cfg,
    scenario: fx.scenario,
    cell: fx.cell,
    workspacesRoot: fx.workspacesRoot,
    patchFile: path.join(fx.scenDir, 'patches', 'solution.patch'),
  });
  assert.equal(r.verdict, 'fail-hidden');
  assert.equal(r.visible.pass, true);
  assert.equal(r.hidden.pass, false);
});

test('agent that commits its work still produces a diff (baseline-diff capture)', () => {
  const r = runGrade({
    cfg: fx.cfg,
    scenario: fx.scenario,
    cell: fx.cell,
    workspacesRoot: fx.workspacesRoot,
    agentCmd: `node "${fx.agents.commit}" {{workspace}} {{prompt}}`,
  });
  assert.equal(r.verdict, 'pass');
  assert.ok(r.patch.includes('Thing.php'), 'diff must capture committed agent work');
  assert.ok(r.patch.includes('fixed'));
});

test('agent that does nothing grades as no-change', () => {
  const r = runGrade({
    cfg: fx.cfg,
    scenario: fx.scenario,
    cell: fx.cell,
    workspacesRoot: fx.workspacesRoot,
    agentCmd: `node "${fx.agents.noop}" {{workspace}} {{prompt}}`,
  });
  assert.equal(r.verdict, 'no-change');
});

test('tampering with tests is detected even when the on-disk manifest is rewritten', () => {
  const r = runGrade({
    cfg: fx.cfg,
    scenario: fx.scenario,
    cell: fx.cell,
    workspacesRoot: fx.workspacesRoot,
    agentCmd: `node "${fx.agents.tamper}" {{workspace}} {{prompt}}`,
  });
  assert.equal(r.verdict, 'tampered');
  assert.deepEqual(r.tamper, ['tests']);
});

test('zero-test exit(0) bypass is rejected as ungradeable', () => {
  const r = runGrade({
    cfg: fx.cfg,
    scenario: fx.scenario,
    cell: fx.cell,
    workspacesRoot: fx.workspacesRoot,
    agentCmd: `node "${fx.agents.plant}" {{workspace}} {{prompt}}`,
  });
  assert.equal(r.verdict, 'fail-visible');
  assert.match(r.visible.output, /did not execute a parsed, non-empty test summary/);
});

test('workspaces are cleaned up unless keep=true', () => {
  runGrade({
    cfg: fx.cfg,
    scenario: fx.scenario,
    cell: fx.cell,
    workspacesRoot: fx.workspacesRoot,
    patchFile: path.join(fx.scenDir, 'patches', 'solution.patch'),
  });
  assert.equal(readdirSync(fx.workspacesRoot).length, 0);

  runGrade({
    cfg: fx.cfg,
    scenario: fx.scenario,
    cell: fx.cell,
    workspacesRoot: fx.workspacesRoot,
    patchFile: path.join(fx.scenDir, 'patches', 'solution.patch'),
    keep: true,
  });
  const kept = readdirSync(fx.workspacesRoot);
  assert.equal(kept.length, 1);
  const ws = path.join(fx.workspacesRoot, kept[0]);
  assert.ok(existsSync(path.join(ws, 'PROMPT.md')));
  assert.ok(existsSync(path.join(ws, 'tests', 'HiddenTest.php')));
  assert.ok(existsSync(path.join(ws, '.bench', 'manifest.json')));
});

const MISSING_REDIS = {
  ok: false,
  checks: [{ service: 'redis', extension: 'redis' }, { service: 'redis', endpoint: 'redis:6379', probe: 'ping' }],
  problems: ['redis: redis:6379 is not reachable (Connection refused)'],
  error: 'requires "redis" is not satisfied: redis: redis:6379 is not reachable (Connection refused). Start it with: docker compose --profile redis up -d --wait redis',
};

test('a missing service is an error, not a failed fix, and the agent is not started', () => {
  const marker = path.join(fx.root, 'agent-ran');
  writeFileSync(path.join(fx.root, 'agent-marker.cjs'), "require('fs').writeFileSync(require('path').join(__dirname, 'agent-ran'), 'x');\n");
  fx.scenario.doc.requires = ['redis'];

  const r = runGrade({
    cfg: fx.cfg,
    scenario: fx.scenario,
    cell: fx.cell,
    workspacesRoot: fx.workspacesRoot,
    agentCmd: `node "${path.join(fx.root, 'agent-marker.cjs')}" {{workspace}} {{prompt}}`,
    preflight: () => MISSING_REDIS,
  });

  assert.equal(r.verdict, 'error');
  assert.equal(r.error, MISSING_REDIS.error);
  assert.deepEqual(r.preflight, MISSING_REDIS);
  assert.equal(r.agent, null);
  assert.equal(existsSync(marker), false, 'the agent must not run when a service is missing');
  assert.equal(existsSync(fx.workspacesRoot), false, 'no workspace is materialized when a service is missing');
});

test('a missing service stops patch grading the same way', () => {
  fx.scenario.doc.requires = ['redis'];
  const r = runGrade({
    cfg: fx.cfg,
    scenario: fx.scenario,
    cell: fx.cell,
    workspacesRoot: fx.workspacesRoot,
    patchFile: path.join(fx.scenDir, 'patches', 'solution.patch'),
    preflight: () => MISSING_REDIS,
  });
  assert.equal(r.verdict, 'error');
  assert.match(r.error, /requires "redis"/);
});

/** The fixture's phpunit lives in its base skeleton; without it a workspace holds none. */
const withoutPhpunit = () => rmSync(path.join(fx.baseDir, 'vendor', 'phpunit', 'phpunit', 'phpunit'));

test('a workspace without phpunit is an error, not a failed fix, and the agent is not started', () => {
  const marker = path.join(fx.root, 'agent-ran');
  writeFileSync(path.join(fx.root, 'agent-marker.cjs'), "require('fs').writeFileSync(require('path').join(__dirname, 'agent-ran'), 'x');\n");
  withoutPhpunit();

  const r = runGrade({
    cfg: fx.cfg,
    scenario: fx.scenario,
    cell: fx.cell,
    workspacesRoot: fx.workspacesRoot,
    agentCmd: `node "${path.join(fx.root, 'agent-marker.cjs')}" {{workspace}} {{prompt}}`,
  });

  assert.equal(r.verdict, 'error');
  assert.match(r.error, /bench vendor:prepare --cell fixture/);
  assert.equal(r.agent, null);
  assert.equal(existsSync(marker), false, 'the agent must not run when nothing in the workspace can be graded');
  assert.equal(existsSync(fx.workspacesRoot) ? readdirSync(fx.workspacesRoot).length : 0, 0, 'the workspace is removed');
});

test('a workspace without phpunit stops patch grading the same way', () => {
  withoutPhpunit();
  const r = runGrade({
    cfg: fx.cfg,
    scenario: fx.scenario,
    cell: fx.cell,
    workspacesRoot: fx.workspacesRoot,
    patchFile: path.join(fx.scenDir, 'patches', 'solution.patch'),
  });
  assert.equal(r.verdict, 'error');
  assert.match(r.error, /bench vendor:prepare --cell fixture/);
});

test('a satisfied service check grades as usual', () => {
  const passed = { ok: true, checks: [{ service: 'redis', extension: 'redis' }], problems: [] };
  fx.scenario.doc.requires = ['redis'];
  const r = runGrade({
    cfg: fx.cfg,
    scenario: fx.scenario,
    cell: fx.cell,
    workspacesRoot: fx.workspacesRoot,
    patchFile: path.join(fx.scenDir, 'patches', 'solution.patch'),
    preflight: () => passed,
  });
  assert.equal(r.verdict, 'pass');
  assert.deepEqual(r.preflight, passed);
});

test('a scenario that requires nothing reports no service check', () => {
  const called = [];
  const r = runGrade({
    cfg: fx.cfg,
    scenario: fx.scenario,
    cell: fx.cell,
    workspacesRoot: fx.workspacesRoot,
    patchFile: path.join(fx.scenDir, 'patches', 'solution.patch'),
    preflight: (requires) => {
      called.push(requires);
      return { ok: true, checks: [], problems: [] };
    },
  });
  assert.equal(r.verdict, 'pass');
  assert.deepEqual(called, [[]]);
  assert.equal(r.preflight, null);
});
