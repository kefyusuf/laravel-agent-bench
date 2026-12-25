import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig, cfgPath } from '../src/config.mjs';
import { discoverScenarios } from '../src/scenarios.mjs';
import { buildScoreTable } from '../src/report.mjs';

const cfg = loadConfig();
const readme = readFileSync(path.join(cfg._root, 'README.md'), 'utf8');

test('README score table is the current bench report output', () => {
  const block = readme.match(/<!-- bench-report:start -->\n([\s\S]*?)\n<!-- bench-report:end -->/);
  assert.ok(block, 'README must delimit the generated score table with bench-report markers');

  const { markdown } = buildScoreTable(path.join(cfg._root, cfg.paths.var, 'gate-reports'), cfgPath(cfg, 'scenarios'));
  assert.equal(block[1], markdown);
});

test('README scenario index lists every scenario directory, once', () => {
  const index = readme.split('## Scenario index')[1]?.split('\n## ')[0];
  assert.ok(index, 'README must have a "## Scenario index" section');

  const listed = [...index.matchAll(/^\| `([a-z0-9-]+)` \|/gm)].map((m) => m[1]).sort();
  assert.deepEqual(listed, discoverScenarios(cfgPath(cfg, 'scenarios')).map((s) => s.id).sort());
});

test('README states, from the manifests, how many scenarios can be diagnosed', () => {
  const stated = readme.match(/`diagnosis_keywords`, which (\d+) of the (\d+) have today/);
  assert.ok(stated, 'README must say how many scenarios have diagnosis keywords');

  const scenarios = discoverScenarios(cfgPath(cfg, 'scenarios'));
  assert.equal(stated[1], String(scenarios.filter((s) => s.doc.diagnosis_keywords?.length > 0).length));
  assert.equal(stated[2], String(scenarios.length));
});
