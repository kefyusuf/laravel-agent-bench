import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { materializeWorkspace, tamperCheck, extractPatch, applyPatch, readManifest, renderComposerJson } from '../src/materialize.mjs';
import { makeFixture } from './helpers.fixture.mjs';

let fx;
let ws;

beforeEach(() => {
  fx = makeFixture();
  ws = path.join(fx.root, 'ws');
});

afterEach(() => {
  fx.cleanup();
});

test('materialize renders composer tokens, applies overlay precedence, creates git baseline', () => {
  const manifest = materializeWorkspace({ baseDir: fx.baseDir, scenarioDir: fx.scenDir, cell: fx.cell, outDir: ws, withHidden: false, vendorDir: null });

  const composer = JSON.parse(readFileSync(path.join(ws, 'composer.json'), 'utf8'));
  assert.equal(composer.laravel, '^13.0');
  assert.equal(readFileSync(path.join(ws, 'README.md'), 'utf8'), 'overridden readme\n');
  assert.ok(existsSync(path.join(ws, 'tests', 'BaseTest.php')), 'base test file present');
  assert.ok(existsSync(path.join(ws, 'tests', 'FeatureTest.php')), 'snapshot test file present');
  assert.ok(!existsSync(path.join(ws, 'hidden')), 'hidden tests excluded from agent view');

  assert.match(manifest.initialCommit, /^[0-9a-f]{40}$/);
  assert.ok(manifest.protected['tests']['tests/BaseTest.php']);
});

test('hidden tests are included when withHidden=true', () => {
  materializeWorkspace({ baseDir: fx.baseDir, scenarioDir: fx.scenDir, cell: fx.cell, outDir: ws, withHidden: true, vendorDir: null });
  assert.ok(existsSync(path.join(ws, 'tests', 'HiddenTest.php')));
});

test('tamper check flags modified, added and deleted test files', () => {
  materializeWorkspace({ baseDir: fx.baseDir, scenarioDir: fx.scenDir, cell: fx.cell, outDir: ws, withHidden: false, vendorDir: null });
  assert.deepEqual(tamperCheck(ws), [], 'clean workspace has no violations');

  writeFileSync(path.join(ws, 'tests', 'BaseTest.php'), '<?php // tampered\n');
  assert.deepEqual(tamperCheck(ws), ['tests']);

  // restore, then plant a file in the protected tree
  writeFileSync(path.join(ws, 'tests', 'BaseTest.php'), '<?php // base test\n');
  assert.deepEqual(tamperCheck(ws), [], 'restored workspace is clean');

  writeFileSync(path.join(ws, 'tests', 'PlantedTest.php'), '<?php // planted\n');
  assert.deepEqual(tamperCheck(ws), ['tests'], 'a file added under a protected path is a violation');

  // remove it, then delete a protected file
  rmSync(path.join(ws, 'tests', 'PlantedTest.php'));
  assert.deepEqual(tamperCheck(ws), [], 'workspace without the planted file is clean');

  rmSync(path.join(ws, 'tests', 'FeatureTest.php'));
  assert.deepEqual(tamperCheck(ws), ['tests'], 'a protected file deleted is a violation');
});

test('extractPatch captures worktree changes; patch re-applies to a fresh workspace', () => {
  materializeWorkspace({ baseDir: fx.baseDir, scenarioDir: fx.scenDir, cell: fx.cell, outDir: ws, withHidden: false, vendorDir: null });
  writeFileSync(path.join(ws, 'app', 'Http', 'Broken.php'), '<?php class Broken { /* fixed */ }\n');
  const patch = extractPatch(ws);
  assert.ok(patch.includes('diff --git'), 'patch is a unified diff');
  assert.ok(patch.includes('Broken.php'));

  const ws2 = path.join(fx.root, 'ws2');
  materializeWorkspace({ baseDir: fx.baseDir, scenarioDir: fx.scenDir, cell: fx.cell, outDir: ws2, withHidden: false, vendorDir: null });
  const applied = applyPatch(ws2, patch);
  assert.ok(applied.ok, `patch should re-apply: ${applied.stderr}`);
  assert.equal(readFileSync(path.join(ws2, 'app', 'Http', 'Broken.php'), 'utf8'), '<?php class Broken { /* fixed */ }\n');
});

test('applyPatch rejects garbage', () => {
  materializeWorkspace({ baseDir: fx.baseDir, scenarioDir: fx.scenDir, cell: fx.cell, outDir: ws, withHidden: false, vendorDir: null });
  const applied = applyPatch(ws, 'this is not a patch');
  assert.equal(applied.ok, false);
});

test('manifest round-trips', () => {
  materializeWorkspace({ baseDir: fx.baseDir, scenarioDir: fx.scenDir, cell: fx.cell, outDir: ws, withHidden: false, vendorDir: null });
  const m = readManifest(ws);
  assert.ok(m.protectedPaths.includes('phpunit.xml') || m.protectedPaths.includes('composer.json'));
});

test('composer.json pins the PHP version a cell is locked for, when the cell names one', () => {
  const cell = { laravel: '^12.0', phpunit: '^11.5', php: '^8.2' };
  // without phpPlatform the template is returned with its tokens replaced, as before
  assert.equal(renderComposerJson(fx.baseDir, cell), '{"laravel":"^12.0","phpunit":"^11.5","php":"^8.2"}');

  const pinned = renderComposerJson(fx.baseDir, { ...cell, phpPlatform: '8.2.0' });
  assert.deepEqual(JSON.parse(pinned), {
    laravel: '^12.0',
    phpunit: '^11.5',
    php: '^8.2',
    config: { platform: { php: '8.2.0' } },
  });
  // rendered the same way every time: the lock is compared with it byte for byte
  assert.equal(renderComposerJson(fx.baseDir, { ...cell, phpPlatform: '8.2.0' }), pinned);
});
