import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(repoRoot, 'scripts', 'gen-all-patches.mjs');

/**
 * Committed patches that `scripts/gen-all-patches.mjs` has no definition for. No manifest
 * names any of them, so the gate does not use them. Each is a stale file; whether to delete
 * it is the repository owner's. The list has to be exactly these, so that one more fails here.
 */
const UNSCRIPTED = ['reservation-race/distractor-watch-no-retry.patch'];

function run(args) {
  return spawnSync(process.execPath, [script, ...args], { cwd: repoRoot, encoding: 'utf8' });
}

/** "<scenario>/<file>" → text, for every .patch under a scenarios directory. */
function patchesUnder(scenariosDir) {
  const out = new Map();
  for (const family of readdirSync(scenariosDir)) {
    const familyPath = path.join(scenariosDir, family);
    if (!statSync(familyPath).isDirectory()) continue;
    for (const id of readdirSync(familyPath)) {
      const dir = path.join(familyPath, id, 'patches');
      if (!statSync(path.join(familyPath, id)).isDirectory() || !statSync(dir, { throwIfNoEntry: false })) continue;
      for (const name of readdirSync(dir)) {
        if (name.endsWith('.patch')) out.set(`${id}/${name}`, readFileSync(path.join(dir, name), 'utf8'));
      }
    }
  }
  return out;
}

test('every committed patch is what the generator produces, byte for byte', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bench-genpatch-'));
  try {
    // the generator writes elsewhere than over the committed files, and the two are compared here
    const out = path.join(dir, 'out');
    const res = run(['--out', out]);
    assert.equal(res.status, 0, res.stderr);

    const generated = new Map();
    for (const scenario of readdirSync(out)) {
      for (const name of readdirSync(path.join(out, scenario))) generated.set(`${scenario}/${name}`, readFileSync(path.join(out, scenario, name), 'utf8'));
    }
    const committed = patchesUnder(path.join(repoRoot, 'scenarios'));

    assert.deepEqual([...committed.keys()].filter((key) => !generated.has(key)).sort(), UNSCRIPTED, 'committed patches that the generator does not define');
    assert.deepEqual([...generated.keys()].filter((key) => !committed.has(key)), [], 'patches the generator defines that are not committed');
    for (const [key, text] of generated) {
      assert.equal(text, committed.get(key), `${key} is not what scripts/gen-all-patches.mjs produces. Regenerate it; a patch is not edited by hand.`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--check writes nothing, passes on a faithful copy, and names a patch that differs or that it does not define', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bench-genpatch-'));
  try {
    // two scenarios of the default cohort, copied whole: their snapshots and the patches to
    // compare with. Two, because a check has to keep each scenario's patches to itself.
    const scenariosDir = path.join(dir, 'scenarios');
    const copied = [['cross-feature', 'webhook-payout-idempotency'], ['queues', 'double-refund']];
    for (const [family, id] of copied) cpSync(path.join(repoRoot, 'scenarios', family, id), path.join(scenariosDir, family, id), { recursive: true });
    const check = () => run(['--check', '--scenarios-dir', scenariosDir]);
    const before = patchesUnder(scenariosDir);

    const faithful = check();
    assert.equal(faithful.status, 0, faithful.stderr);
    assert.match(faithful.stderr, new RegExp(`checked ${before.size} patches .*: all as generated`));
    assert.equal(before.size, 5, 'the copy holds the five patches of two scenarios');
    assert.deepEqual(patchesUnder(scenariosDir), before, 'a check that passes leaves every file as it was');

    const hand = path.join(scenariosDir, 'cross-feature', 'webhook-payout-idempotency', 'patches', 'distractor-unique-job.patch');
    const original = readFileSync(hand, 'utf8');
    writeFileSync(hand, original.replace('uniqueId', 'uniqueKey'));

    const edited = check();
    assert.equal(edited.status, 1);
    assert.match(edited.stderr, /webhook-payout-idempotency\/distractor-unique-job\.patch: differs from what the script generates/);
    assert.equal(readFileSync(hand, 'utf8'), original.replace('uniqueId', 'uniqueKey'), 'a check that fails rewrites nothing either');

    writeFileSync(hand, original);
    writeFileSync(path.join(scenariosDir, 'queues', 'double-refund', 'patches', 'distractor-by-hand.patch'), 'diff --git a/app/x b/app/x\n');

    const stray = check();
    assert.equal(stray.status, 1);
    assert.match(stray.stderr, /double-refund\/distractor-by-hand\.patch: committed, but the script has no definition for it/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an unknown --scenario is refused, and --check takes no --out', () => {
  const unknown = run(['--scenario', 'no-such-scenario', '--out', path.join(tmpdir(), 'bench-nowhere')]);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /scenario "no-such-scenario" not found/);

  const both = run(['--check', '--out', path.join(tmpdir(), 'bench-nowhere')]);
  assert.equal(both.status, 2);
  assert.match(both.stderr, /--check writes nothing/);
});
