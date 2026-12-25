import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig, cfgPath } from '../src/config.mjs';
import { discoverScenarios } from '../src/scenarios.mjs';
import { buildScoreTable } from '../src/report.mjs';
import { SERVICES } from '../src/preflight.mjs';
import { CLOSED_SECTIONS, REQUIRED_FIELDS, classToWorkspacePath } from '../src/schema.mjs';

const cfg = loadConfig();
const readme = readFileSync(path.join(cfg._root, 'README.md'), 'utf8');
const file = (rel) => readFileSync(path.join(cfg._root, rel), 'utf8');

/** The services of each compose profile, in the order docker-compose.yml declares them. */
function profileServices(compose) {
  const out = {};
  let service = null;
  for (const line of compose.split('\n')) {
    const head = line.match(/^ {2}([a-z0-9-]+):$/);
    if (head) service = head[1];
    const profiles = line.match(/^ +profiles: \[(.*)\]$/);
    if (profiles) for (const p of profiles[1].matchAll(/"([^"]+)"/g)) (out[p[1]] ??= []).push(service);
  }
  return out;
}

/** The fenced bash blocks of a Markdown file. */
function bashBlocks(markdown) {
  return [...markdown.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1].split('\n'));
}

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

test('every step list that runs the dynamic gate in the container starts the Redis services first', () => {
  const profiles = profileServices(file('docker-compose.yml'));
  const lists = [
    ...bashBlocks(readme).map((lines) => ['README.md', lines]),
    ...bashBlocks(file('CONTRIBUTING.md')).map((lines) => ['CONTRIBUTING.md', lines]),
  ].filter(([, lines]) => lines.some((l) => l.includes('npm run docker:gate')));

  assert.ok(lists.length >= 4, 'README and CONTRIBUTING each have two step lists that run the gate');
  for (const [name, lines] of lists) {
    const gate = lines.findIndex((l) => l.includes('npm run docker:gate'));
    for (const [profile, services] of Object.entries(profiles)) {
      const command = `docker compose --profile ${profile} up -d --wait ${services.join(' ')}`;
      const at = lines.findIndex((l) => l.includes(command));
      assert.ok(at >= 0, `${name}: the step list runs the gate without starting ${services.join(', ')}`);
      assert.ok(at < gate, `${name}: ${command} comes after npm run docker:gate`);
    }
  }
});

test('every command given for starting a compose profile names its services and waits for them', () => {
  const profiles = profileServices(file('docker-compose.yml'));
  assert.deepEqual(Object.keys(profiles).sort(), ['redis', 'redis-cluster']);

  for (const [profile, services] of Object.entries(profiles)) {
    const expected = `docker compose --profile ${profile} up -d --wait ${services.join(' ')}`;
    for (const name of ['README.md', 'CONTRIBUTING.md', 'docker-compose.yml', 'src/preflight.mjs', '.github/workflows/benchmark.yml']) {
      // up to the end of the line, or to the quote, backtick or comment that closes the command
      const given = [...file(name).matchAll(new RegExp(`docker compose --profile ${profile} up -d[^\\n\`'"#]*`, 'g'))].map((m) => m[0].trim());
      if (name === 'README.md' || name === 'src/preflight.mjs') assert.ok(given.length > 0, `${name} does not say how to start the ${profile} profile`);
      for (const command of given) assert.equal(command, expected, `${name}: ${command}`);
    }
  }
});

test('no document mounts an agent credential under /root, which is not the home of the container user', () => {
  const documents = [
    'README.md',
    'CONTRIBUTING.md',
    'docker-compose.yml',
    'examples/codex-agent-host.mjs',
    ...readdirSync(path.join(cfg._root, 'docs')).filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`),
  ];
  for (const name of documents) {
    // the bench container runs as bench, whose home is /home/bench (docker/Dockerfile)
    assert.doesNotMatch(file(name), /:\/root\/\./, `${name} mounts something under /root`);
  }
});

test('README names every verdict the grader and the diagnosis mode assign', () => {
  const assigned = (name) => new Set([...file(name).matchAll(/verdict\s*[:=]\s*'([a-z-]+)'/g)].map((m) => m[1]));
  const graded = assigned('src/grade.mjs');
  const diagnosed = assigned('src/diagnose.mjs');
  assert.ok(graded.size >= 8 && diagnosed.size >= 3, `the sources assign ${graded.size} and ${diagnosed.size} verdicts; the pattern no longer finds them`);

  // the grader's are the lists that start with "Verdicts:"; the diagnosis mode's are named where that mode is described
  const lists = [...readme.matchAll(/^.*Verdicts: /gm)];
  assert.ok(lists.length > 0, 'README must have a line that starts with "Verdicts:"');
  for (const list of lists) {
    const start = list.index + list[0].length;
    const named = new Set([...readme.slice(start, readme.indexOf('\n\n', start)).matchAll(/`([a-z-]+)`/g)].map((m) => m[1]));
    for (const verdict of graded) assert.ok(named.has(verdict), `a verdict list of the README does not name ${verdict}`);
  }
  for (const verdict of diagnosed) assert.ok(readme.includes(`\`${verdict}\``), `README does not name the diagnosis verdict ${verdict}`);

  // a test summary that does not parse is graded fail-visible or fail-hidden (src/grade.mjs), not error
  assert.doesNotMatch(readme, /`error`[^`\n]*\b(unparsed|no parsed)/, 'README gives `error` a cause the code grades as a failed fix');
});

test('README names every environment variable the harness reads', () => {
  const names = new Set(Object.values(SERVICES).map((s) => s.endpoints?.env).filter(Boolean));
  for (const name of readdirSync(path.join(cfg._root, 'src')).filter((f) => f.endsWith('.mjs'))) {
    for (const m of file(`src/${name}`).matchAll(/\benv\.([A-Z][A-Z0-9_]{2,})/g)) names.add(m[1]);
  }
  assert.ok([...names].some((n) => n.startsWith('BENCH_')), 'src/phpunit.mjs and src/vendor.mjs read a BENCH_ variable');

  for (const name of names) assert.match(readme, new RegExp(`\`${name}\``), `README does not name ${name}`);
});

/** The part of a Markdown file under the first heading at level 2 or 3 that matches `heading`, up to the next heading of its level or higher. */
function section(markdown, heading) {
  const parts = markdown.split(/\n(?=#{2,3} )/);
  const at = parts.findIndex((s) => heading.test(s.split('\n')[0]));
  if (at < 0) return null;
  const level = parts[at].match(/^#+/)[0].length;
  let text = '';
  for (let i = at; i < parts.length && (i === at || parts[i].match(/^#+/)[0].length > level); i++) text += `${parts[i]}\n`;
  return text;
}

test('FORMAT.md names every field of the manifest that the validator and the schema accept', () => {
  const format = file('docs/FORMAT.md');
  const schema = JSON.parse(file('schema/scenario.schema.json'));
  const fields = new Set([
    ...REQUIRED_FIELDS,
    'validation',
    'diagnosis_keywords',
    'intentional_defect',
    'intentional_defects',
    'task',
    ...Object.values(CLOSED_SECTIONS).flat(),
    ...Object.keys(schema.properties),
  ]);
  assert.ok(fields.size >= 25, `the sources name ${fields.size} fields; the pattern no longer finds them`);

  // in backticks in the prose, or in quotes in an example
  for (const field of fields) assert.ok(format.includes(`\`${field}\``) || format.includes(`"${field}"`), `FORMAT.md does not name the field ${field}`);
  for (const service of Object.keys(SERVICES)) assert.ok(format.includes(`\`${service}\``), `FORMAT.md does not name the service ${service}`);
});

test('FORMAT.md documents the three manifest forms with the limits the validator applies', () => {
  const format = file('docs/FORMAT.md');
  const forms = section(format, /forms/i);
  assert.ok(forms, 'FORMAT.md must have a section on the forms a manifest takes');

  assert.match(forms, /"intentional_defects"[\s\S]{0,600}?at least 2/, 'the multi-defect form and its minimum');
  assert.match(forms, /"feature_spec"[\s\S]{0,300}?40/, 'the build form and the length of its specification');
  assert.match(forms, /not both/, 'the two defect forms are exclusive');
  assert.match(forms, /"kind": "build"`[\s\S]{0,120}?neither/, 'a build task carries no defect');
});

test('the rule a family follows is in FORMAT.md, and the schema points there without promising a registry', () => {
  const format = file('docs/FORMAT.md');
  const schema = JSON.parse(file('schema/scenario.schema.json'));
  const pattern = schema.properties.family.pattern;

  const families = section(format, /famil/i);
  assert.ok(families, 'FORMAT.md must have a section on families');
  assert.ok(families.includes('<area>/<topic>'), 'the section gives the shape of a family');
  assert.ok(families.includes(pattern), 'the section gives the pattern the schema and the validator apply');
  assert.match(families, /directory/, 'the section says that the area is the directory of the scenario');
  assert.match(schema.properties.family.description, /docs\/FORMAT\.md/, 'the schema points at FORMAT.md');
  assert.doesNotMatch(schema.properties.family.description, /registry/, 'FORMAT.md holds a rule, not a registry');
});

test('FORMAT.md says which class namespaces are verified, which is what the validator maps', () => {
  assert.notEqual(classToWorkspacePath('App\\Jobs\\ProcessPayout'), null);
  assert.notEqual(classToWorkspacePath('Database\\Factories\\OrderFactory'), null);
  assert.equal(classToWorkspacePath('Database\\Seeders\\DatabaseSeeder'), null);

  const format = file('docs/FORMAT.md');
  for (const namespace of ['App\\', 'Database\\Factories\\']) assert.ok(format.includes(namespace), `FORMAT.md does not name the namespace ${namespace}`);
  assert.match(format, /other namespace[\s\S]{0,200}not verified/, 'FORMAT.md must say that a class in any other namespace is not verified');
});

test('the README describes the base skeleton by the Laravel versions the support matrix gives a cell', () => {
  const matrix = file('docs/SUPPORT-MATRIX.md');
  const withCell = [...matrix.matchAll(/^\| Laravel (\d+) \|(.*)\|$/gm)].filter((m) => m[2].includes('laravel-')).map((m) => Number(m[1])).sort();
  assert.deepEqual(withCell, [12, 13], 'the support matrix gives cells to these Laravel versions');

  const line = readme.split('\n').find((l) => l.includes('stubs/base/'));
  assert.ok(line, 'README must describe stubs/base/');
  const described = [...line.match(/\(([^)]*)\)/)[1].matchAll(/\d+/g)].map((m) => Number(m[0])).sort();
  assert.deepEqual(described, withCell, 'README describes the base skeleton as compatible with other versions than the matrix has cells for');
});
