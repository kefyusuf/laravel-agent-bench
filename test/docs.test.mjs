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

test('README scenario index lists every scenario directory, once, with the family and difficulty of its manifest', () => {
  const index = readme.split('## Scenario index')[1]?.split('\n## ')[0];
  assert.ok(index, 'README must have a "## Scenario index" section');

  const rows = [...index.matchAll(/^\| `([a-z0-9-]+)` \| ([^|]+) \| (\d+) \|$/gm)].map((m) => ({ id: m[1], family: m[2].trim(), difficulty: Number(m[3]) }));
  const scenarios = discoverScenarios(cfgPath(cfg, 'scenarios'));
  assert.deepEqual(rows.map((r) => r.id).sort(), scenarios.map((s) => s.id).sort());

  for (const row of rows) {
    const { doc } = scenarios.find((s) => s.id === row.id);
    assert.equal(row.difficulty, doc.difficulty, `${row.id}: difficulty`);
    // The first half of the family column is the family directory. The second half is a label
    // with no source in a manifest: "auth / policy bypass" where the manifest says auth/gate-before.
    assert.equal(row.family.split('/')[0].trim(), doc.family.split('/')[0], `${row.id}: family`);
  }
});

test('README states, from the manifests, how many scenarios can be diagnosed', () => {
  const stated = readme.match(/`diagnosis_keywords`, which (\d+) of the (\d+) have today/);
  assert.ok(stated, 'README must say how many scenarios have diagnosis keywords');

  const scenarios = discoverScenarios(cfgPath(cfg, 'scenarios'));
  assert.equal(stated[1], String(scenarios.filter((s) => s.doc.diagnosis_keywords?.length > 0).length));
  assert.equal(stated[2], String(scenarios.length));
});
