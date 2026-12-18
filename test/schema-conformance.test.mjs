import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverScenarios } from '../src/scenarios.mjs';
import { CLOSED_SECTIONS, REQUIRED_FIELDS } from '../src/schema.mjs';

// No JSON Schema engine runs in CI: the harness has no dependencies. These tests read the
// schema as data and keep it and the hand-written validator describing the same contract:
// the same required fields, the same fields in each closed section, and no committed
// manifest outside what the schema declares. Types and the three manifest forms (oneOf)
// are not checked here. To run an engine over the manifests, see docs/FORMAT.md.

const root = fileURLToPath(new URL('..', import.meta.url));
const bench = JSON.parse(fs.readFileSync(path.join(root, 'bench.json'), 'utf8'));
const schema = JSON.parse(fs.readFileSync(path.join(root, ...bench.paths.schema.split('/')), 'utf8'));
const manifests = discoverScenarios(path.join(root, bench.paths.scenarios)).filter((s) => s.doc);

test('the schema and the validator require the same fields', () => {
  assert.deepEqual([...schema.required].sort(), [...REQUIRED_FIELDS].sort());
});

test('closed sections accept the same fields in the schema and in the validator', () => {
  const inSchema = closedSections(schema, '', {});
  const inValidator = Object.fromEntries(Object.entries(CLOSED_SECTIONS).map(([name, fields]) => [name, [...fields].sort()]));
  assert.deepEqual(inSchema, inValidator);
});

test('no committed manifest carries a field the schema leaves undeclared', () => {
  assert.ok(manifests.length > 0, 'no scenarios found');
  for (const { id, doc } of manifests) {
    assert.deepEqual(undeclaredFields(doc, schema, '', []), [], id);
  }
});

test('the schema does not list matrix cells; bench.json is the only place a cell is defined', () => {
  const { laravel } = schema.properties;
  assert.equal(laravel.type, 'array');
  assert.equal(laravel.items.type, 'string');
  for (const keyword of ['enum', 'const', 'pattern']) {
    assert.equal(laravel.items[keyword], undefined, `laravel.items.${keyword} would duplicate bench.json`);
  }
});

test('$id is the canonical URL of the schema in this repository', () => {
  const expected = `https://raw.githubusercontent.com/kefyusuf/laravel-agent-bench/main/${bench.paths.schema}`;
  assert.equal(schema.$id, expected);
});

/** Closed objects in the schema with the fields each declares, keyed by manifest path: "/validation/cells/items" becomes "validation.cells[]". */
function closedSections(sch, at, out) {
  if (!sch || typeof sch !== 'object') return out;
  if (Array.isArray(sch)) {
    sch.forEach((sub, i) => closedSections(sub, `${at}/${i}`, out));
    return out;
  }
  if (at !== '' && sch.additionalProperties === false && sch.properties) {
    out[at.replace(/^\//, '').replaceAll('/', '.').replace(/\.items$/, '[]')] = Object.keys(sch.properties).sort();
  }
  for (const [key, sub] of Object.entries(sch.properties ?? {})) closedSections(sub, `${at}/${key}`, out);
  if (sch.items) closedSections(sch.items, `${at}/items`, out);
  return out;
}

/** Fields a manifest carries that the schema does not declare, in the objects the schema closes. */
function undeclaredFields(doc, sch, at, out) {
  if (Array.isArray(doc)) {
    if (sch?.items) doc.forEach((item, i) => undeclaredFields(item, sch.items, `${at}/${i}`, out));
    return out;
  }
  if (!doc || typeof doc !== 'object' || !sch?.properties) return out;
  if (sch.additionalProperties === false) {
    for (const key of Object.keys(doc)) {
      if (!(key in sch.properties)) out.push(`${at}/${key}`);
    }
  }
  for (const [key, sub] of Object.entries(sch.properties)) {
    if (key in doc) undeclaredFields(doc[key], sub, `${at}/${key}`, out);
  }
  return out;
}
