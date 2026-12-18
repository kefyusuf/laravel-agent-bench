import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { makeFixture } from './helpers.fixture.mjs';
import { discoverScenarios } from '../src/scenarios.mjs';
import { validateDynamic, validateStructural } from '../src/validate.mjs';

const PROTECTED_PATHS = ['composer.json', 'phpunit.xml', 'tests', 'bootstrap/app.php', 'bootstrap/providers.php', 'vendor'];
const DISTRACTOR = 'distractor:patches/distractor.patch';
const GATE_STEPS = [
  'broken/visible-green',
  'broken/hidden-red',
  'solution/visible-green',
  'solution/hidden-green',
  `${DISTRACTOR}/visible-green`,
  `${DISTRACTOR}/hidden-red`,
];

/**
 * A phpunit stand-in for the dynamic gate, run through BENCH_PHP=node. The visible suite
 * is always green. The hidden suite is green only when the workspace code carries the
 * reference fix ("// fixed"), which is exactly what the fixture's solution patch adds and
 * its distractor patch does not. FAKE_PHPUNIT overrides that: "always-green", "always-red",
 * or "error-until-fixed" (the hidden suite errors out, instead of failing an assertion,
 * until the reference fix is applied).
 */
const FAKE_PHPUNIT = [
  "const fs = require('fs');",
  "const path = require('path');",
  'const ws = process.cwd();',
  "const hasHidden = fs.existsSync(path.join(ws, 'tests', 'HiddenTest.php'));",
  "const code = fs.readFileSync(path.join(ws, 'app', 'Http', 'Broken.php'), 'utf8');",
  "const mode = process.env.FAKE_PHPUNIT || 'state';",
  'if (hasHidden) {',
  "  const fixed = code.includes('// fixed');",
  "  const green = mode === 'always-green' || (mode !== 'always-red' && fixed);",
  '  if (!green) {',
  "    console.log(mode === 'error-until-fixed' ? 'Tests: 2, Assertions: 1, Errors: 2.' : 'Tests: 2, Assertions: 2, Failures: 1.');",
  '    process.exit(1);',
  '  }',
  '}',
  "console.log(hasHidden ? 'OK (2 tests, 4 assertions)' : 'OK (1 test, 2 assertions)');",
  'process.exit(0);',
].join('\n');

function makeValidateFixture() {
  const fx = makeFixture();
  const cfg = {
    _root: fx.root,
    paths: { base: 'base', var: 'var', scenarios: 'scenarios' },
    matrix: [fx.cell],
    grader: { protectedPaths: PROTECTED_PATHS },
  };
  return { ...fx, cfg, scenario: discoverScenarios(path.join(fx.root, 'scenarios'))[0], workspacesRoot: path.join(fx.root, 'var', 'workspaces') };
}

/** A vendor cache for the fixture cell whose phpunit is the stand-in above. */
function installFakeVendor(fx) {
  const vendorDir = path.join(fx.root, 'var', 'vendor', fx.cell.id);
  mkdirSync(path.join(vendorDir, 'phpunit', 'phpunit'), { recursive: true });
  writeFileSync(path.join(vendorDir, 'autoload.php'), '<?php // autoload\n');
  writeFileSync(path.join(vendorDir, 'phpunit', 'phpunit', 'phpunit'), FAKE_PHPUNIT);
}

const failing = (report) => report.steps.filter((s) => !s.pass).map((s) => s.name);

beforeEach(() => {
  process.env.BENCH_PHP = 'node';
});

afterEach(() => {
  delete process.env.BENCH_PHP;
  delete process.env.FAKE_PHPUNIT;
});

// ── structural ────────────────────────────────────────────────────────────────

test('validateStructural accepts a well-formed scenario', () => {
  const fx = makeValidateFixture();
  try {
    const r = validateStructural(fx.cfg, fx.scenario);
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.warnings, []);
    assert.equal(r.ok, true);
  } finally {
    fx.cleanup();
  }
});

test('validateStructural reports a missing patch artifact', () => {
  const fx = makeValidateFixture();
  try {
    rmSync(path.join(fx.scenDir, 'patches', 'solution.patch'));
    const r = validateStructural(fx.cfg, fx.scenario);
    assert.equal(r.ok, false);
    assert.ok(r.errors.some((e) => e.includes('missing patch artifact: solution')), r.errors.join('\n'));
  } finally {
    fx.cleanup();
  }
});

test('validateStructural reports a family that does not match the area directory', () => {
  const fx = makeValidateFixture();
  try {
    fx.scenario.doc.family = 'other/none';
    const r = validateStructural(fx.cfg, fx.scenario);
    assert.equal(r.ok, false);
    assert.ok(r.errors.some((e) => e.includes('does not match directory segment "demo"')), r.errors.join('\n'));
  } finally {
    fx.cleanup();
  }
});

test('validateStructural reports a public-surface class missing from the snapshot', () => {
  const fx = makeValidateFixture();
  try {
    fx.scenario.doc.public_surface.classes.push('App\\Gone');
    const r = validateStructural(fx.cfg, fx.scenario);
    assert.equal(r.ok, false);
    assert.ok(r.errors.some((e) => e.includes('public_surface class "App\\Gone" maps to missing snapshot file')), r.errors.join('\n'));
  } finally {
    fx.cleanup();
  }
});

test('validateStructural reports a scenario with no hidden tests', () => {
  const fx = makeValidateFixture();
  try {
    rmSync(path.join(fx.scenDir, 'hidden'), { recursive: true });
    const r = validateStructural(fx.cfg, fx.scenario);
    assert.equal(r.ok, false);
    assert.ok(r.errors.some((e) => e.includes('no hidden tests found under hidden/')), r.errors.join('\n'));
  } finally {
    fx.cleanup();
  }
});

test('validateStructural reports a patch that does not apply', () => {
  const fx = makeValidateFixture();
  try {
    writeFileSync(path.join(fx.scenDir, 'patches', 'solution.patch'), [
      '--- a/app/Http/Broken.php',
      '+++ b/app/Http/Broken.php',
      '@@ -1,1 +1,2 @@',
      ' this context line does not exist',
      '+// fixed',
      '',
    ].join('\n'));
    const r = validateStructural(fx.cfg, fx.scenario);
    assert.equal(r.ok, false);
    assert.ok(r.errors.some((e) => e.includes('patch "solution" does not apply cleanly')), r.errors.join('\n'));
  } finally {
    fx.cleanup();
  }
});

test('validateStructural warns about a snapshot test that looks hidden without failing the scenario', () => {
  const fx = makeValidateFixture();
  try {
    writeFileSync(path.join(fx.scenDir, 'snapshot', 'tests', 'HiddenLeakTest.php'), '<?php // leak\n');
    const r = validateStructural(fx.cfg, fx.scenario);
    assert.equal(r.ok, true);
    assert.ok(r.warnings.some((w) => w.includes('snapshot test looks like a hidden test')), r.warnings.join('\n'));
  } finally {
    fx.cleanup();
  }
});

// ── dynamic ───────────────────────────────────────────────────────────────────

test('validateDynamic runs the six gate steps and passes a well-formed scenario', () => {
  const fx = makeValidateFixture();
  try {
    installFakeVendor(fx);
    const r = validateDynamic(fx.cfg, fx.scenario, fx.cell, { workspacesRoot: fx.workspacesRoot });
    assert.equal(r.fatal, null);
    assert.deepEqual(r.steps.map((s) => s.name), GATE_STEPS);
    assert.deepEqual(failing(r), []);
    assert.equal(r.ok, true);
    assert.equal(readdirSync(fx.workspacesRoot).length, 0, 'the workspace is removed unless keep is set');
  } finally {
    fx.cleanup();
  }
});

test('validateDynamic rejects a scenario whose hidden suite passes on the broken snapshot', () => {
  const fx = makeValidateFixture();
  try {
    installFakeVendor(fx);
    process.env.FAKE_PHPUNIT = 'always-green';
    const r = validateDynamic(fx.cfg, fx.scenario, fx.cell, { workspacesRoot: fx.workspacesRoot });
    assert.equal(r.ok, false);
    assert.deepEqual(failing(r), ['broken/hidden-red', `${DISTRACTOR}/hidden-red`]);
  } finally {
    fx.cleanup();
  }
});

test('validateDynamic rejects a reference fix that leaves the hidden suite red', () => {
  const fx = makeValidateFixture();
  try {
    installFakeVendor(fx);
    process.env.FAKE_PHPUNIT = 'always-red';
    const r = validateDynamic(fx.cfg, fx.scenario, fx.cell, { workspacesRoot: fx.workspacesRoot });
    assert.equal(r.ok, false);
    assert.deepEqual(failing(r), ['solution/hidden-green']);
  } finally {
    fx.cleanup();
  }
});

// Characterisation, not a requirement: the gate accepts any non-zero exit with a parsed
// summary as RED, so a hidden suite that errors out counts the same as one that fails an
// assertion. #2 tracks telling the two apart.
test('validateDynamic currently accepts a hidden suite that errors as RED', () => {
  const fx = makeValidateFixture();
  try {
    installFakeVendor(fx);
    process.env.FAKE_PHPUNIT = 'error-until-fixed';
    const r = validateDynamic(fx.cfg, fx.scenario, fx.cell, { workspacesRoot: fx.workspacesRoot });
    assert.deepEqual(failing(r), []);
    assert.equal(r.ok, true);
  } finally {
    fx.cleanup();
  }
});

test('validateDynamic reports a fatal error when a patch does not apply during the gate', () => {
  const fx = makeValidateFixture();
  try {
    installFakeVendor(fx);
    writeFileSync(path.join(fx.scenDir, 'patches', 'distractor.patch'), 'this is not a patch');
    const r = validateDynamic(fx.cfg, fx.scenario, fx.cell, { workspacesRoot: fx.workspacesRoot });
    assert.equal(r.ok, false);
    assert.ok(r.fatal.includes('patch "patches/distractor.patch" failed to apply'), r.fatal);
    assert.deepEqual(r.steps.map((s) => s.name), GATE_STEPS.slice(0, 4));
  } finally {
    fx.cleanup();
  }
});

test('validateDynamic fails with a complete report when the cell has no vendor cache', () => {
  const fx = makeValidateFixture();
  try {
    const r = validateDynamic(fx.cfg, fx.scenario, fx.cell, { workspacesRoot: fx.workspacesRoot });
    assert.deepEqual(r, {
      scenario: 'demo-scenario',
      cell: 'fixture',
      ok: false,
      fatal: 'no vendor cache for cell "fixture"; run `bench vendor:prepare --cell fixture`',
      steps: [],
    });
  } finally {
    fx.cleanup();
  }
});

test('validateDynamic keeps the workspace when keep is set', () => {
  const fx = makeValidateFixture();
  try {
    installFakeVendor(fx);
    validateDynamic(fx.cfg, fx.scenario, fx.cell, { workspacesRoot: fx.workspacesRoot, keep: true });
    assert.equal(readdirSync(fx.workspacesRoot).length, 1);
  } finally {
    fx.cleanup();
  }
});

const REDIS_CHECKS = [{ service: 'redis', extension: 'redis' }, { service: 'redis', endpoint: 'redis:6379', probe: 'ping' }];
const MISSING_REDIS = {
  ok: false,
  checks: REDIS_CHECKS,
  problems: ['redis: redis:6379 is not reachable (Connection refused)'],
  error: 'requires "redis" is not satisfied: redis: redis:6379 is not reachable (Connection refused)',
};

test('validateDynamic reports a failed service check as its only step, and stops there', () => {
  const fx = makeValidateFixture();
  try {
    installFakeVendor(fx);
    fx.scenario.doc.requires = ['redis'];
    const r = validateDynamic(fx.cfg, fx.scenario, fx.cell, { workspacesRoot: fx.workspacesRoot, preflight: () => MISSING_REDIS });

    assert.equal(r.ok, false);
    assert.equal(r.fatal, MISSING_REDIS.error);
    assert.deepEqual(r.steps.map((s) => [s.name, s.pass]), [['preflight', false]]);
    assert.deepEqual(r.steps[0].problems, MISSING_REDIS.problems);
    assert.equal(r.steps[0].output, MISSING_REDIS.problems[0]);
  } finally {
    fx.cleanup();
  }
});

test('validateDynamic reports a passed service check ahead of the gate steps', () => {
  const fx = makeValidateFixture();
  try {
    installFakeVendor(fx);
    fx.scenario.doc.requires = ['redis'];
    const passed = { ok: true, checks: REDIS_CHECKS, problems: [] };
    const r = validateDynamic(fx.cfg, fx.scenario, fx.cell, { workspacesRoot: fx.workspacesRoot, preflight: () => passed });

    assert.equal(r.ok, true);
    assert.deepEqual(r.steps[0], { name: 'preflight', pass: true, code: null, checks: REDIS_CHECKS, problems: [], output: '' });
    assert.deepEqual(r.steps.slice(1).map((s) => s.name), GATE_STEPS);
  } finally {
    fx.cleanup();
  }
});
