import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { composerCalls, writeFakeComposer } from './helpers.fake-composer.mjs';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(repoRoot, 'bin', 'bench.mjs');

function runCli(args) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
}

/**
 * Copy a default-cohort scenario under an id that exists nowhere in the default cohort.
 * `id` tells the copies in one cohort apart; `laravel` narrows the cells the copy declares.
 */
function makePrivateScenario(dir, { id = 'private-copy', difficulty, laravel } = {}) {
  const scenariosDir = path.join(dir, 'scenarios');
  const scenarioDir = path.join(scenariosDir, 'queues', id);
  cpSync(path.join(repoRoot, 'scenarios', 'queues', 'double-refund'), scenarioDir, { recursive: true });
  const manifestPath = path.join(scenarioDir, 'scenario.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.id = id;
  manifest.family = `queues/${id}`;
  manifest.user_request = 'Private cohort marker request: verify the settlement pipeline end to end.';
  if (difficulty !== undefined) manifest.difficulty = difficulty;
  if (laravel !== undefined) manifest.laravel = laravel;
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return { scenariosDir, marker: manifest.user_request };
}

test('validate --out writes the same report that --json prints', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bench-cli-'));
  try {
    const outFile = path.join(dir, 'report.json');
    const res = runCli(['validate', '--scenario', 'rate-limiter-missing-key', '--json', '--out', outFile]);

    assert.equal(res.status, 0, res.stderr);
    const printed = JSON.parse(res.stdout);
    assert.equal(printed.length, 1);
    assert.equal(printed[0].scenario, 'rate-limiter-missing-key');
    assert.ok(existsSync(outFile), '--out file must be written');
    assert.deepEqual(JSON.parse(readFileSync(outFile, 'utf8')), printed);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('validate --out writes the report even when the gate fails', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bench-cli-'));
  try {
    // a scenario whose solution patch artifact is missing fails the structural gate
    const scenariosDir = path.join(dir, 'scenarios');
    const scenarioDir = path.join(scenariosDir, 'queues', 'broken-copy');
    cpSync(path.join(repoRoot, 'scenarios', 'queues', 'double-refund'), scenarioDir, { recursive: true });
    const manifestPath = path.join(scenarioDir, 'scenario.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.id = 'broken-copy';
    manifest.family = 'queues/broken';
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    rmSync(path.join(scenarioDir, 'patches', 'solution.patch'));
    const outFile = path.join(dir, 'report.json');

    const res = runCli(['validate', '--scenario', 'broken-copy', '--scenarios-dir', scenariosDir, '--json', '--out', outFile]);

    assert.equal(res.status, 1);
    assert.ok(existsSync(outFile), '--out file must be written when the gate fails');
    const [entry] = JSON.parse(readFileSync(outFile, 'utf8'));
    assert.equal(entry.scenario, 'broken-copy');
    assert.equal(entry.structural, false);
    assert.ok(entry.errors.some((e) => e.includes('missing patch artifact')), entry.errors.join('\n'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('materialize --scenarios-dir materializes a scenario from a private cohort', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bench-cli-'));
  try {
    const { scenariosDir, marker } = makePrivateScenario(dir);
    const out = path.join(dir, 'ws');
    const res = runCli(['materialize', '--scenario', 'private-copy', '--scenarios-dir', scenariosDir, '--out', out]);

    assert.equal(res.status, 0, res.stderr);
    assert.ok(readFileSync(path.join(out, 'PROMPT.md'), 'utf8').includes(marker), 'prompt must come from the private manifest');
    assert.ok(existsSync(path.join(out, 'app', 'Jobs', 'SettleSubscriptionJob.php')), 'snapshot must come from the private scenario');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('prompt --scenarios-dir prints the prompt of a private scenario', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bench-cli-'));
  try {
    const { scenariosDir, marker } = makePrivateScenario(dir);
    const res = runCli(['prompt', '--scenario', 'private-copy', '--scenarios-dir', scenariosDir]);

    assert.equal(res.status, 0, res.stderr);
    assert.ok(res.stdout.includes(marker), 'prompt must come from the private manifest');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('list --scenarios-dir lists only the private cohort', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bench-cli-'));
  try {
    const { scenariosDir } = makePrivateScenario(dir);
    const res = runCli(['list', '--scenarios-dir', scenariosDir, '--json']);

    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(JSON.parse(res.stdout).map((s) => s.id), ['private-copy']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('report --scenarios-dir reads difficulty from the private cohort', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bench-cli-'));
  try {
    // the source scenario is difficulty 4; the private copy declares 1 so the
    // column can only come from the private manifest
    const { scenariosDir } = makePrivateScenario(dir, { difficulty: 1 });
    const evidenceDir = path.join(dir, 'evidence');
    mkdirSync(evidenceDir, { recursive: true });
    writeFileSync(path.join(evidenceDir, 'agent-run-zeta-private-copy.json'), JSON.stringify([{ scenario: 'private-copy', verdict: 'pass' }]));
    const outFile = path.join(dir, 'table.md');

    const res = runCli(['report', '--dir', evidenceDir, '--scenarios-dir', scenariosDir, '--out', outFile, '--quiet']);

    assert.equal(res.status, 0, res.stderr);
    const table = readFileSync(outFile, 'utf8');
    assert.ok(table.includes('| Scenario | difficulty | zeta |'), table);
    assert.ok(table.includes('| private-copy | 1 | ✅ pass |'), table);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('bench --version prints the package version', () => {
  const res = runCli(['--version']);
  assert.equal(res.status, 0, res.stderr);
  const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  assert.equal(res.stdout.trim(), pkg.version);
});

const COMMANDS = ['list', 'validate', 'materialize', 'prompt', 'run', 'run-all', 'diagnose', 'report', 'vendor:lock', 'vendor:prepare'];
const FLAGS = ['--json', '--out', '--dynamic', '--keep', '--with-hidden', '--scenario', '--cell', '--scenarios-dir', '--agent', '--judge', '--patch', '--runs', '--model', '--quiet', '--dir'];

test('bench --help and bench help print the usage of every command', () => {
  for (const argv of [['--help'], ['help']]) {
    const res = runCli(argv);
    assert.equal(res.status, 0, res.stderr);
    const listed = [...res.stdout.matchAll(/^ {2}bench (\S+)/gm)].map((m) => m[1]);
    assert.deepEqual(listed, COMMANDS);
    for (const flag of FLAGS) assert.ok(res.stdout.includes(flag), `${flag} is missing from the usage`);
  }
});

test('an unknown or missing command exits 2 and lists every command', () => {
  for (const argv of [[], ['bogus']]) {
    const res = runCli(argv);
    assert.equal(res.status, 2);
    for (const cmd of COMMANDS) assert.ok(res.stderr.includes(`bench ${cmd} `), `bench ${cmd} is missing from: ${res.stderr}`);
  }
});

test('--flag=value is accepted', () => {
  const res = runCli(['validate', '--scenario=rate-limiter-missing-key', '--json']);
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(JSON.parse(res.stdout).map((r) => r.scenario), ['rate-limiter-missing-key']);
});

test('an unknown flag, a stray positional or a missing value exits 2 with the usage', () => {
  for (const argv of [['list', '--bogus', '1'], ['list', 'extra'], ['prompt', '--scenario']]) {
    const res = runCli(argv);
    assert.equal(res.status, 2, `bench ${argv.join(' ')} should exit 2`);
    assert.ok(res.stderr.includes(`bench ${argv[0]}`), res.stderr);
  }
});

test('bench <command> --help prints the usage of that command', () => {
  const res = runCli(['run', '--help']);
  assert.equal(res.status, 0, res.stderr);
  assert.ok(res.stdout.trim().startsWith('usage: bench run --scenario <id>'), res.stdout);
});

test('an agent command with a mistyped placeholder is rejected before anything is graded', () => {
  const cases = [
    { argv: ['run', '--scenario', 'rate-limiter-missing-key', '--agent', 'echo wrong {{workdir}}'], missing: ['{{workspace}}', '{{prompt}}'] },
    { argv: ['run-all', '--scenario', 'rate-limiter-missing-key', '--agent', 'true {{workspace}}'], missing: ['{{prompt}}'] },
    { argv: ['diagnose', '--scenario', 'rate-limiter-missing-key', '--agent', 'true {{workspace}} {{prompt}}', '--judge', 'echo judge'], missing: ['{{prompt}}'] },
  ];
  for (const { argv, missing } of cases) {
    const res = runCli(argv);
    assert.equal(res.status, 2, `bench ${argv[0]}: expected exit 2, got ${res.status} (${res.stdout.trim()})`);
    for (const p of missing) assert.ok(res.stderr.includes(p), `${p} not named in: ${res.stderr}`);
    assert.equal(res.stdout, '', 'nothing must be graded or printed');
  }
});

test('run-all refuses an unknown --scenario with the message the other commands print', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bench-cli-'));
  try {
    const out = path.join(dir, 'runs');
    const res = runCli(['run-all', '--scenario', 'no-such-scenario', '--agent', 'true {{workspace}} {{prompt}}', '--out', out]);

    assert.equal(res.status, 2, `expected exit 2, got ${res.status} (${res.stdout.trim()})`);
    assert.match(res.stderr, /^bench: scenario "no-such-scenario" not found \(see: bench list\)/);
    assert.equal(res.stdout, '', 'nothing must be graded or printed');
    assert.ok(!existsSync(out), 'no run directory is created for a sweep that cannot happen');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a cell that none of the selected scenarios declares is refused by every grading command', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bench-cli-'));
  try {
    // a cohort of one scenario that declares laravel 12 only, asked for laravel 13
    const { scenariosDir } = makePrivateScenario(dir, { laravel: ['^12.0'] });
    const agent = 'true {{workspace}} {{prompt}}';
    const out = path.join(dir, 'out');
    const cases = [
      ['run', '--scenario', 'private-copy', '--agent', agent],
      ['run-all', '--agent', agent, '--out', path.join(out, 'runs')],
      ['diagnose', '--scenario', 'private-copy', '--agent', agent],
      ['validate', '--dynamic', '--scenario', 'private-copy', '--json', '--out', path.join(out, 'report.json')],
    ];
    for (const argv of cases) {
      const res = runCli([...argv, '--cell', 'laravel-13', '--scenarios-dir', scenariosDir]);

      assert.equal(res.status, 2, `bench ${argv[0]}: expected exit 2, got ${res.status} (${res.stdout.trim()})`);
      assert.match(res.stderr, /^bench: nothing to grade: scenario "private-copy" does not declare cell "laravel-13" \(laravel \^13\.0\)/);
      assert.equal(res.stdout, '', `bench ${argv[0]}: nothing must be graded or printed`);
    }
    assert.ok(!existsSync(out), 'nothing is written for a run that cannot happen');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the message counts the scenarios and names every cell asked for', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bench-cli-'));
  try {
    // two scenarios that declare a laravel no cell of the matrix has, every cell asked for
    const first = makePrivateScenario(dir, { id: 'private-copy', laravel: ['^14.0'] });
    makePrivateScenario(dir, { id: 'private-twin', laravel: ['^14.0'] });

    const res = runCli(['run-all', '--agent', 'true {{workspace}} {{prompt}}', '--out', path.join(dir, 'runs'), '--scenarios-dir', first.scenariosDir]);

    assert.equal(res.status, 2, `expected exit 2, got ${res.status} (${res.stdout.trim()})`);
    assert.match(res.stderr, /^bench: nothing to grade: none of the 2 scenarios selected declares cell "laravel-13" \(laravel \^13\.0\), cell "laravel-12" \(laravel \^12\.0\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a scenario whose manifest cannot be read is reported by the command, not taken for an empty sweep', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bench-cli-'));
  try {
    const { scenariosDir } = makePrivateScenario(dir);
    writeFileSync(path.join(scenariosDir, 'queues', 'private-copy', 'scenario.json'), '{');

    const res = runCli(['run', '--scenario', 'private-copy', '--agent', 'true {{workspace}} {{prompt}}', '--scenarios-dir', scenariosDir]);

    assert.equal(res.status, 1, `expected exit 1, got ${res.status} (${res.stdout.trim()})`);
    assert.match(res.stdout, /^ERROR\s+private-copy @ laravel-13$/m);
    assert.doesNotMatch(res.stderr, /nothing to grade/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('run-all says so when the cohort holds no scenario, instead of passing an empty sweep', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bench-cli-'));
  try {
    const nowhere = path.join(dir, 'nowhere');
    const out = path.join(dir, 'runs');
    const res = runCli(['run-all', '--agent', 'true {{workspace}} {{prompt}}', '--out', out, '--scenarios-dir', nowhere]);

    assert.equal(res.status, 2, `expected exit 2, got ${res.status} (${res.stdout.trim()})`);
    assert.match(res.stderr, /^bench: no scenario found under ".*[\\/]nowhere"; nothing to grade/);
    assert.equal(res.stdout, '', 'nothing must be graded or printed');
    assert.ok(!existsSync(out), 'no run directory is created for a sweep that cannot happen');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('read-only commands do not create the var directory', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bench-cli-'));
  try {
    // a checkout of the harness alone: help, list and report need no scenarios or stubs
    for (const rel of ['bin', 'src', 'bench.json', 'package.json']) {
      cpSync(path.join(repoRoot, rel), path.join(dir, rel), { recursive: true });
    }
    const nowhere = path.join(dir, 'does-not-exist');
    for (const argv of [['--help'], ['list', '--scenarios-dir', nowhere], ['report', '--dir', nowhere, '--quiet']]) {
      const res = spawnSync(process.execPath, [path.join(dir, 'bin', 'bench.mjs'), ...argv], { cwd: dir, encoding: 'utf8' });
      assert.equal(res.status, 0, res.stderr);
    }
    assert.ok(!existsSync(path.join(dir, 'var')), 'a read-only command created var/');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * A checkout of the harness with one fixture cell: what the vendor commands need, and
 * nothing else. Composer is the stand-in from helpers.fake-composer.mjs.
 */
function copyHarnessWithFixtureCell(dir) {
  for (const rel of ['bin', 'src', 'package.json']) {
    cpSync(path.join(repoRoot, rel), path.join(dir, rel), { recursive: true });
  }
  const bench = JSON.parse(readFileSync(path.join(repoRoot, 'bench.json'), 'utf8'));
  bench.paths = { ...bench.paths, locks: 'stubs/locks' };
  bench.matrix = [{ id: 'fixture', laravel: '^13.0', php: '^8.3', phpunit: '^11.5', tier: 'active' }];
  writeFileSync(path.join(dir, 'bench.json'), JSON.stringify(bench, null, 2));
  const base = path.join(dir, 'stubs', 'base');
  mkdirSync(base, { recursive: true });
  writeFileSync(path.join(base, 'composer.json.in'), '{"laravel":"%%LARAVEL%%","phpunit":"%%PHPUNIT%%","php":"%%PHP%%"}');
  writeFileSync(path.join(base, '.gitignore'), '.bench/\n');
  return { composer: writeFakeComposer(dir), log: path.join(dir, 'composer-calls.log'), lockDir: path.join(dir, 'stubs', 'locks', 'fixture') };
}

function runCliIn(dir, fx, args) {
  return spawnSync(process.execPath, [path.join(dir, 'bin', 'bench.mjs'), ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, BENCH_COMPOSER: fx.composer, FAKE_COMPOSER_LOG: fx.log },
  });
}

test('vendor:prepare refuses a cell without a lock file and runs no composer', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bench-cli-'));
  try {
    const fx = copyHarnessWithFixtureCell(dir);
    const res = runCliIn(dir, fx, ['vendor:prepare', '--cell', 'fixture']);

    assert.equal(res.status, 1);
    assert.match(res.stderr, /no lock file for cell "fixture"\. Run `bench vendor:lock --cell fixture` and commit what it writes\./);
    assert.deepEqual(composerCalls(fx.log), []);
    assert.ok(!existsSync(path.join(dir, 'var')), 'no vendor cache is built from an unlocked cell');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('vendor:lock has composer lock the rendered composer.json, and vendor:prepare installs from that lock', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bench-cli-'));
  try {
    const fx = copyHarnessWithFixtureCell(dir);

    const locked = runCliIn(dir, fx, ['vendor:lock', '--cell', 'fixture']);
    assert.equal(locked.status, 0, locked.stderr);
    assert.match(locked.stdout, /^locked fixture: laravel\/framework not locked, phpunit\/phpunit not locked\n$/);
    assert.equal(readFileSync(path.join(fx.lockDir, 'composer.json'), 'utf8'), '{"laravel":"^13.0","phpunit":"^11.5","php":"^8.3"}');
    assert.ok(existsSync(path.join(fx.lockDir, 'composer.lock')));

    const prepared = runCliIn(dir, fx, ['vendor:prepare', '--cell', 'fixture']);
    assert.equal(prepared.status, 0, prepared.stderr);
    assert.match(prepared.stdout, /^vendor cache ready: .*fixture \(laravel\/framework v13\.0\.0, phpunit\/phpunit 11\.5\.58\)\n$/);
    assert.ok(existsSync(path.join(dir, 'var', 'vendor', 'fixture', 'composer', 'installed.json')));

    assert.deepEqual(composerCalls(fx.log).map((c) => c.args), [
      ['update', '--no-install', '--no-interaction', '--no-progress'],
      ['validate', '--no-check-all', '--no-check-publish'],
      ['install', '--no-interaction', '--prefer-dist', '--no-progress'],
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
