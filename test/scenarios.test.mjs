import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { discoverScenarios, hasHiddenTests, hasVisibleTests, listFilesRecursive } from '../src/scenarios.mjs';

/** A scenario directory tree to discover: areas hold scenario directories and noise. */
function makeCohort() {
  const root = mkdtempSync(path.join(tmpdir(), 'bench-scenarios-'));
  const scenariosDir = path.join(root, 'scenarios');
  const add = (area, id, manifest) => {
    const dir = path.join(scenariosDir, area, id);
    mkdirSync(path.join(dir, 'snapshot', 'tests'), { recursive: true });
    mkdirSync(path.join(dir, 'hidden', 'tests'), { recursive: true });
    writeFileSync(path.join(dir, 'scenario.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
    writeFileSync(path.join(dir, 'snapshot', 'tests', 'VisibleTest.php'), '<?php // visible\n');
    writeFileSync(path.join(dir, 'hidden', 'tests', 'HiddenTest.php'), '<?php // hidden\n');
    return dir;
  };
  return { root, scenariosDir, add, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const manifest = (id, family) => ({ id, family });

test('discoverScenarios lists every scenario directory in its own sort order', () => {
  const fx = makeCohort();
  try {
    // "authz" extends "auth", and the sort key is area and id joined into one string:
    // authz/alpha sorts before auth/zeta, which is not the order a directory listing gives.
    fx.add('auth', 'zeta', manifest('zeta', 'auth/z'));
    fx.add('authz', 'beta', manifest('beta', 'authz/b'));
    fx.add('authz', 'alpha', manifest('alpha', 'authz/a'));
    // entries that are not scenarios: a dot directory, a loose file, a directory without a manifest
    mkdirSync(path.join(fx.scenariosDir, '.hidden', 'x'), { recursive: true });
    mkdirSync(path.join(fx.scenariosDir, 'notes'), { recursive: true });
    writeFileSync(path.join(fx.scenariosDir, 'notes', 'README.md'), 'notes\n');
    mkdirSync(path.join(fx.scenariosDir, 'auth', 'not-a-scenario'), { recursive: true });

    const found = discoverScenarios(fx.scenariosDir);
    assert.deepEqual(found.map((s) => `${s.familyDir}/${s.id}`), ['authz/alpha', 'authz/beta', 'auth/zeta']);
    assert.equal(found[0].doc.id, 'alpha');
  } finally {
    fx.cleanup();
  }
});

test('discoverScenarios records a parse error instead of throwing', () => {
  const fx = makeCohort();
  try {
    fx.add('auth', 'broken', '{ not json');
    const [scenario] = discoverScenarios(fx.scenariosDir);
    assert.equal(scenario.id, 'broken');
    assert.equal(scenario.doc, null);
    assert.match(String(scenario.parseError), /^SyntaxError.*JSON/);
  } finally {
    fx.cleanup();
  }
});

test('discoverScenarios returns nothing for a directory that does not exist', () => {
  assert.deepEqual(discoverScenarios(path.join(tmpdir(), 'bench-scenarios-does-not-exist')), []);
});

test('listFilesRecursive returns sorted POSIX-style relative paths', () => {
  const fx = makeCohort();
  try {
    const dir = path.join(fx.root, 'tree');
    mkdirSync(path.join(dir, 'a'), { recursive: true });
    mkdirSync(path.join(dir, 'b'), { recursive: true });
    writeFileSync(path.join(dir, 'b', 'z.php'), 'z\n');
    writeFileSync(path.join(dir, 'b', 'a.php'), 'a\n');
    writeFileSync(path.join(dir, 'a', 'm.php'), 'm\n');
    assert.deepEqual(listFilesRecursive(dir), ['a/m.php', 'b/a.php', 'b/z.php']);
  } finally {
    fx.cleanup();
  }
});

test('hasVisibleTests and hasHiddenTests look for Test classes in the right place', () => {
  const fx = makeCohort();
  try {
    const dir = fx.add('auth', 'with-tests', manifest('with-tests', 'auth/t'));
    assert.equal(hasVisibleTests(dir), true);
    assert.equal(hasHiddenTests(dir), true);

    rmSync(path.join(dir, 'hidden', 'tests', 'HiddenTest.php'));
    assert.equal(hasHiddenTests(dir), false);
  } finally {
    fx.cleanup();
  }
});
