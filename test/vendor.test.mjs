import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { makeFixture } from './helpers.fixture.mjs';
import { composerCalls, writeFakeComposer } from './helpers.fake-composer.mjs';
import { loadConfig } from '../src/config.mjs';
import { renderComposerJson } from '../src/materialize.mjs';
import { discoverScenarios } from '../src/scenarios.mjs';
import { validateDynamic } from '../src/validate.mjs';
import { TRACKED_PACKAGES, installedVersions, lockCell, lockFiles, lockStatus, prepareVendor } from '../src/vendor.mjs';

let fx;
let cfg;
let files;
let log;
let composer;

beforeEach(() => {
  fx = makeFixture();
  cfg = { _root: fx.root, paths: { base: 'base', var: 'var', locks: 'locks' }, matrix: [fx.cell] };
  files = lockFiles(cfg, fx.cell);
  log = path.join(fx.root, 'composer-calls.log');
  composer = writeFakeComposer(fx.root);
});

afterEach(() => {
  fx.cleanup();
});

/** Run a composer command the way the harness does, with extra variables for the stand-in:
 * one command string through the shell, never a command plus an argument list. */
const run = (extraEnv = {}) => (command, args, cwd) => spawnSync([command, ...args].join(' '), {
  cwd,
  shell: true,
  encoding: 'utf8',
  env: { ...process.env, FAKE_COMPOSER_LOG: log, ...extraEnv },
});

/** Put a lock for the cell into the repository the way `vendor:lock` leaves it. */
function commitLock({ manifest, lock = '{"packages":[]}' } = {}) {
  mkdirSync(files.dir, { recursive: true });
  writeFileSync(files.manifestPath, manifest ?? renderComposerJson(fx.baseDir, fx.cell));
  writeFileSync(files.lockPath, lock);
}

const LOCK_HINT = 'Run `bench vendor:lock --cell fixture` and commit what it writes.';

test('a cell without a lock file has none', () => {
  assert.deepEqual(lockStatus(cfg, fx.cell), { ok: false, problems: ['no lock file for cell "fixture"'] });
  assert.deepEqual(lockStatus({ ...cfg, paths: { base: 'base', var: 'var' } }, fx.cell), { ok: false, problems: ['bench.json has no "paths.locks"'] });
});

test('a lock generated from another composer.json is out of date', () => {
  commitLock({ manifest: '{"laravel":"^12.0","phpunit":"^11.5","php":"^8.2"}' });
  assert.deepEqual(lockStatus(cfg, fx.cell), {
    ok: false,
    problems: ['the lock for cell "fixture" was generated from another composer.json: base/composer.json.in or bench.json changed since'],
  });

  commitLock();
  assert.deepEqual(lockStatus(cfg, fx.cell), { ok: true, problems: [] });
});

test('lockCell has composer write the lock beside the rendered composer.json', () => {
  const versions = lockCell({ cfg, cell: fx.cell, composer, run: run() });

  assert.deepEqual(composerCalls(log).map((c) => [c.cwd, c.args]), [
    [files.dir, ['update', '--no-install', '--no-interaction', '--no-progress']],
  ]);
  assert.equal(readFileSync(files.manifestPath, 'utf8'), renderComposerJson(fx.baseDir, fx.cell));
  assert.deepEqual(JSON.parse(readFileSync(files.lockPath, 'utf8')), { locked: 'by update' });
  assert.equal(lockStatus(cfg, fx.cell).ok, true);
  assert.deepEqual(versions, { 'laravel/framework': null, 'phpunit/phpunit': null });
});

test('lockCell leaves the repository as it was when composer fails', () => {
  const failing = () => (command, args, cwd) => ({ ...run()(command, args, cwd), status: 1, stderr: 'composer: no network' });
  const attempt = () => lockCell({ cfg, cell: fx.cell, composer, run: failing() });

  assert.throws(attempt, /composer update failed for cell "fixture":\ncomposer: no network/);
  assert.deepEqual(existsSync(files.dir) ? readdirSync(files.dir) : [], [], 'a failed first lock writes nothing');

  commitLock({ lock: '{"packages":[{"name":"laravel/framework","version":"v13.0.0"}]}' });
  const manifestBefore = readFileSync(files.manifestPath, 'utf8');
  const lockBefore = readFileSync(files.lockPath, 'utf8');
  assert.throws(attempt, /composer update failed/);
  assert.equal(readFileSync(files.manifestPath, 'utf8'), manifestBefore);
  assert.equal(readFileSync(files.lockPath, 'utf8'), lockBefore);
  assert.equal(lockStatus(cfg, fx.cell).ok, true, 'the previous lock, with its own composer.json, is still usable');
});

test('prepareVendor runs no composer when the cell has no lock file', () => {
  assert.throws(() => prepareVendor({ cfg, cell: fx.cell, composer, run: run() }), new RegExp(`no lock file for cell "fixture"\\. ${LOCK_HINT}`));
  assert.deepEqual(composerCalls(log), []);
});

test('prepareVendor runs no composer when the lock is out of date', () => {
  commitLock({ manifest: '{"laravel":"^12.0","phpunit":"^11.5","php":"^8.2"}' });
  assert.throws(() => prepareVendor({ cfg, cell: fx.cell, composer, run: run() }), new RegExp(`was generated from another composer\\.json: .*since\\. ${LOCK_HINT}`));
  assert.deepEqual(composerCalls(log), []);
});

test('prepareVendor checks the lock inside the workspace, then installs from it', () => {
  commitLock();
  const r = prepareVendor({ cfg, cell: fx.cell, composer, run: run() });

  const calls = composerCalls(log);
  assert.deepEqual(calls.map((c) => c.args), [
    ['validate', '--no-check-all', '--no-check-publish'],
    ['install', '--no-interaction', '--prefer-dist', '--no-progress'],
  ]);
  const scratch = path.join(fx.root, 'var', 'scratch', 'fixture');
  assert.deepEqual(calls.map((c) => c.cwd), [scratch, scratch]);
  assert.deepEqual(calls.map((c) => c.lock), ['{"packages":[]}', '{"packages":[]}'], 'the committed lock is what composer validates and installs');

  const vendorDir = path.join(fx.root, 'var', 'vendor', 'fixture');
  assert.deepEqual(r, { vendorDir, versions: { 'laravel/framework': 'v13.0.0', 'phpunit/phpunit': '11.5.58' } });
  assert.ok(existsSync(path.join(vendorDir, 'composer', 'installed.json')), 'the vendor tree is copied into the cache');
  assert.equal(existsSync(scratch), false, 'the scratch workspace is removed');
});

test('prepareVendor stops before installing when composer rejects the lock', () => {
  commitLock();
  const rejected = () => prepareVendor({ cfg, cell: fx.cell, composer, run: run({ FAKE_COMPOSER_VALIDATE: 'out-of-date' }) });

  assert.throws(rejected, new RegExp(`composer rejected the lock file for cell "fixture"[\\s\\S]*${LOCK_HINT}`));
  assert.deepEqual(composerCalls(log).map((c) => c.args[0]), ['validate'], 'nothing is installed from a lock composer rejects');
});

test('installedVersions reads what the vendor cache holds', () => {
  const vendorDir = path.join(fx.root, 'vendor', 'fixture');
  assert.equal(installedVersions(vendorDir), null);

  mkdirSync(path.join(vendorDir, 'composer'), { recursive: true });
  writeFileSync(path.join(vendorDir, 'composer', 'installed.json'), JSON.stringify({
    packages: [{ name: 'laravel/framework', version: 'v13.0.0' }, { name: 'phpunit/phpunit', version: '11.5.58' }],
  }));
  assert.deepEqual(installedVersions(vendorDir), { 'laravel/framework': 'v13.0.0', 'phpunit/phpunit': '11.5.58' });
  assert.deepEqual(TRACKED_PACKAGES, ['laravel/framework', 'phpunit/phpunit']);
});

test('a dynamic report names the packages its vendor cache holds', () => {
  // a vendor cache with nothing but an installed.json and a phpunit that is always green
  const vendorDir = path.join(fx.root, 'var', 'vendor', 'fixture');
  mkdirSync(path.join(vendorDir, 'composer'), { recursive: true });
  mkdirSync(path.join(vendorDir, 'phpunit', 'phpunit'), { recursive: true });
  writeFileSync(path.join(vendorDir, 'autoload.php'), '<?php\n');
  writeFileSync(path.join(vendorDir, 'composer', 'installed.json'), JSON.stringify({
    packages: [{ name: 'laravel/framework', version: 'v13.0.0' }, { name: 'phpunit/phpunit', version: '11.5.58' }],
  }));
  writeFileSync(path.join(vendorDir, 'phpunit', 'phpunit', 'phpunit'), "console.log('OK (1 test, 1 assertion)');\n");
  process.env.BENCH_PHP = 'node';

  try {
    const scenario = discoverScenarios(path.join(fx.root, 'scenarios'))[0];
    const report = validateDynamic(cfg, scenario, fx.cell, { workspacesRoot: path.join(fx.root, 'var', 'workspaces') });
    assert.deepEqual(report.dependencies, { 'laravel/framework': 'v13.0.0', 'phpunit/phpunit': '11.5.58' });
  } finally {
    delete process.env.BENCH_PHP;
  }
});

// The committed repository, no PHP needed: CI fails here, before the dynamic job, when
// composer.json.in or bench.json changes without `bench vendor:lock`. That every locked
// package installs on the floor PHP is left to CI, which installs it there.
test('every matrix cell of this repository is locked for a PHP release its constraint admits, and its lock is current', () => {
  const repo = loadConfig();
  for (const cell of repo.matrix) {
    assert.match(cell.phpPlatform ?? '', /^\d+\.\d+\.\d+$/, `${cell.id} names no phpPlatform`);
    const [major, minor] = cell.phpPlatform.split('.');
    assert.equal(cell.php, `^${major}.${minor}`, `${cell.id} is locked for PHP ${cell.phpPlatform}, outside its own constraint`);
    assert.deepEqual(lockStatus(repo, cell), { ok: true, problems: [] }, cell.id);
  }
});
