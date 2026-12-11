import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { materializeWorkspace, renderComposerJson } from './materialize.mjs';
import { tail } from './phpunit.mjs';

/** The packages whose versions a dynamic report records. */
export const TRACKED_PACKAGES = ['laravel/framework', 'phpunit/phpunit'];

/** Where the committed lock of a cell lives: <paths.locks>/<cell>/composer.json and composer.lock. */
export function lockFiles(cfg, cell) {
  const dir = path.join(cfg._root, cfg.paths.locks, cell.id);
  return { dir, manifestPath: path.join(dir, 'composer.json'), lockPath: path.join(dir, 'composer.lock') };
}

/**
 * Compare the committed lock of a cell with what the repository renders today. Composer
 * installs from an out-of-date lock after a warning only, so the gate relies on this.
 */
export function lockStatus(cfg, cell) {
  if (!cfg.paths.locks) return { ok: false, problems: ['bench.json has no "paths.locks"'] };
  const { manifestPath, lockPath } = lockFiles(cfg, cell);
  if (!existsSync(manifestPath) || !existsSync(lockPath)) {
    return { ok: false, problems: [`no lock file for cell "${cell.id}"`] };
  }
  const rendered = renderComposerJson(path.join(cfg._root, cfg.paths.base), cell);
  if (readFileSync(manifestPath, 'utf8') !== rendered) {
    return {
      ok: false,
      problems: [`the lock for cell "${cell.id}" was generated from another composer.json: ${cfg.paths.base}/composer.json.in or bench.json changed since`],
    };
  }
  return { ok: true, problems: [] };
}

/** Composer is a shell command, as before: BENCH_COMPOSER may carry arguments. */
export function runComposer(composer, args, cwd) {
  const res = spawnSync([composer, ...args].join(' '), { cwd, shell: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { status: res.status ?? -1, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function readJsonOrNull(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function versionsOf(packages, names) {
  const byName = new Map((packages ?? []).map((p) => [p.name, p.version]));
  return Object.fromEntries(names.map((name) => [name, byName.get(name) ?? null]));
}

/** Versions of the tracked packages as a lock file pins them. */
export function lockedVersions(lockPath) {
  const lock = readJsonOrNull(lockPath);
  return lock ? versionsOf([...(lock.packages ?? []), ...(lock['packages-dev'] ?? [])], TRACKED_PACKAGES) : null;
}

/** Versions of the tracked packages as a vendor tree holds them; null without an installed.json. */
export function installedVersions(vendorDir) {
  const installed = readJsonOrNull(path.join(vendorDir, 'composer', 'installed.json'));
  return installed ? versionsOf(installed.packages, TRACKED_PACKAGES) : null;
}

/**
 * Regenerate the lock of a cell: write the composer.json the repository renders today and
 * have composer resolve it. The diff of the lock files is the dependency bump to review.
 * When composer fails the repository is left as it was.
 */
export function lockCell({ cfg, cell, composer = process.env.BENCH_COMPOSER || 'composer', run = runComposer }) {
  const { dir, manifestPath, lockPath } = lockFiles(cfg, cell);
  mkdirSync(dir, { recursive: true });
  const before = [manifestPath, lockPath].map((file) => (existsSync(file) ? readFileSync(file, 'utf8') : null));
  writeFileSync(manifestPath, renderComposerJson(path.join(cfg._root, cfg.paths.base), cell));
  try {
    const res = run(composer, ['update', '--no-install', '--no-interaction', '--no-progress'], dir);
    if (res.status !== 0 || !existsSync(lockPath)) {
      throw new Error(`composer update failed for cell "${cell.id}":\n${tail(`${res.stderr}\n${res.stdout}`, 15)}`);
    }
  } catch (e) {
    [manifestPath, lockPath].forEach((file, i) => (before[i] === null ? rmSync(file, { force: true }) : writeFileSync(file, before[i])));
    throw e;
  }
  return lockedVersions(lockPath);
}

const LOCK_HINT = (cell) => `Run \`bench vendor:lock --cell ${cell.id}\` and commit what it writes.`;

/**
 * Build the vendor cache of a cell from its committed lock. Nothing is resolved here.
 * Returns { vendorDir, versions }.
 */
export function prepareVendor({ cfg, cell, composer = process.env.BENCH_COMPOSER || 'composer', run = runComposer }) {
  const status = lockStatus(cfg, cell);
  if (!status.ok) throw new Error(`${status.problems.join('; ')}. ${LOCK_HINT(cell)}`);

  const scratch = path.join(cfg._root, cfg.paths.var, 'scratch', cell.id);
  const last = (res) => tail(`${res.stderr}\n${res.stdout}`, 15);
  try {
    materializeWorkspace({
      baseDir: path.join(cfg._root, cfg.paths.base),
      scenarioDir: null,
      cell,
      outDir: scratch,
      withHidden: false,
      vendorDir: null,
      protectedPaths: cfg.grader?.protectedPaths,
    });
    cpSync(lockFiles(cfg, cell).lockPath, path.join(scratch, 'composer.lock'));

    // Composer installs from an out-of-date lock after a warning only, so ask it first.
    const check = run(composer, ['validate', '--no-check-all', '--no-check-publish'], scratch);
    if (check.status !== 0) {
      throw new Error(`composer rejected the lock file for cell "${cell.id}":\n${last(check)}\n${LOCK_HINT(cell)}`);
    }
    const res = run(composer, ['install', '--no-interaction', '--prefer-dist', '--no-progress'], scratch);
    if (res.status !== 0) {
      throw new Error(`composer install failed for cell "${cell.id}":\n${last(res)}`);
    }

    const vendorDir = path.join(cfg._root, cfg.paths.var, 'vendor', cell.id);
    rmSync(vendorDir, { recursive: true, force: true });
    cpSync(path.join(scratch, 'vendor'), vendorDir, { recursive: true });
    return { vendorDir, versions: installedVersions(vendorDir) };
  } finally {
    if (existsSync(scratch)) rmSync(scratch, { recursive: true, force: true });
  }
}
