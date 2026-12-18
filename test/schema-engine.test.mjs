import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverScenarios } from '../src/scenarios.mjs';
import { validateScenarioDocument } from '../src/schema.mjs';
import { CHECKOUT, CLOSED_SECTIONS, FORMS, RULES, dirName, knownCells, validDoc } from './helpers.schema-rows.mjs';

// The harness has no runtime dependencies. This is the one place a JSON Schema engine runs,
// as a dev dependency: it keeps schema/scenario.schema.json and the hand-written validator
// from drifting apart. The half of that check which needs no engine is
// test/schema-conformance.test.mjs.

let Ajv2020;
try {
  const engine = await import('ajv/dist/2020.js');
  Ajv2020 = engine.Ajv2020 ?? engine.default;
} catch (err) {
  throw new Error('The schema engine check needs the dev dependencies: run `npm install` first.', { cause: err });
}

const root = fileURLToPath(new URL('..', import.meta.url));
const bench = JSON.parse(fs.readFileSync(path.join(root, 'bench.json'), 'utf8'));
const schema = JSON.parse(fs.readFileSync(path.join(root, ...bench.paths.schema.split('/')), 'utf8'));
const manifests = discoverScenarios(path.join(root, bench.paths.scenarios)).filter((s) => s.doc);

test('the scenario schema compiles under a strict 2020-12 engine', () => {
  assert.doesNotThrow(() => new Ajv2020({ strict: true }).compile(schema));
});

test('every committed manifest validates against the schema', () => {
  assert.ok(manifests.length > 0, 'no scenarios found');
  const ajv = new Ajv2020({ strict: true });
  const validate = ajv.compile(schema);
  for (const { id, doc } of manifests) {
    const valid = validate(doc);
    assert.ok(valid, `${id}: ${ajv.errorsText(validate.errors)}`);
  }
});

test('the schema and the validator give the same verdict on every document of the table', () => {
  const ajv = new Ajv2020({ strict: true });
  const validate = ajv.compile(schema);

  const verdicts = (name, change) => {
    const doc = validDoc();
    change(doc);
    const inSchema = validate(doc);
    const errors = validateScenarioDocument(doc, { dirName, knownCells });
    const inValidator = errors.length === 0;
    const detail = `schema ${inSchema ? 'accepts' : `rejects (${ajv.errorsText(validate.errors)})`}, validator ${inValidator ? 'accepts' : `rejects (${errors.join('; ')})`}`;
    return { inSchema, inValidator, detail: `${name}: ${detail}` };
  };

  const disagreements = [];
  for (const [name, accepted, change] of [...FORMS, ...RULES]) {
    const { inSchema, inValidator, detail } = verdicts(name, change);
    if (inSchema !== accepted || inValidator !== accepted) disagreements.push(`${detail}; both should ${accepted ? 'accept' : 'reject'}`);
  }
  for (const [section, change] of CLOSED_SECTIONS) {
    const { inSchema, inValidator, detail } = verdicts(`an unknown field in ${section}`, change);
    if (inSchema || inValidator) disagreements.push(`${detail}; both should reject`);
  }
  assert.deepEqual(disagreements, []);
});

test('a rule that needs the checkout is the validator\'s alone: the schema states no directory name and no matrix cell', () => {
  const validate = new Ajv2020({ strict: true }).compile(schema);
  for (const [name, , change] of CHECKOUT) {
    const doc = validDoc();
    change(doc);
    assert.equal(validate(doc), true, `${name}: the schema cannot know this and must not hardcode it`);
  }
});
