import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateScenarioDocument, classToWorkspacePath } from '../src/schema.mjs';
import { CHECKOUT, CLOSED_SECTIONS, FORMS, RULES, dirName, knownCells, validDoc } from './helpers.schema-rows.mjs';

// The documents come from one table, test/helpers.schema-rows.mjs, that the JSON Schema is
// run over as well (test/schema-engine.test.mjs). Here the hand-written validator alone.

const errorsOf = (change) => {
  const doc = validDoc();
  change(doc);
  return validateScenarioDocument(doc, { dirName, knownCells });
};

test('valid document produces no errors', () => {
  assert.deepEqual(validateScenarioDocument(validDoc(), { dirName, knownCells }), []);
});

test('id must equal directory name', () => {
  const doc = validDoc();
  doc.id = 'other-name';
  const errors = validateScenarioDocument(doc, { dirName, knownCells });
  assert.ok(errors.some((e) => e.includes('directory name')));
});

test('unknown fields are rejected', () => {
  const errors = errorsOf((d) => { d.mystery = 1; });
  assert.ok(errors.some((e) => e.includes('mystery')));
});

test('laravel entries must reference known cells', () => {
  const errors = errorsOf((d) => { d.laravel = ['^11.0']; });
  assert.ok(errors.some((e) => e.includes('^11.0')));
});

test('missing required field is flagged', () => {
  const errors = errorsOf((d) => { delete d.non_obvious_invariant; });
  assert.ok(errors.some((e) => e.includes('non_obvious_invariant')));
});

test('classToWorkspacePath maps App and Database namespaces', () => {
  assert.equal(classToWorkspacePath('App\\Jobs\\Ship\\PackOrder').replaceAll('\\', '/'), 'app/Jobs/Ship/PackOrder.php');
  assert.equal(classToWorkspacePath('Database\\Factories\\UserFactory').replaceAll('\\', '/'), 'database/factories/UserFactory.php');
  assert.equal(classToWorkspacePath('Other\\Thing'), null);
});

test('the validator accepts exactly the documents the table accepts', () => {
  const wrong = [];
  for (const [name, accepted, change] of [...FORMS, ...RULES]) {
    const errors = errorsOf(change);
    if ((errors.length === 0) !== accepted) {
      wrong.push(`${name}: ${errors.length === 0 ? 'accepted' : `rejected (${errors.join('; ')})`}, should be ${accepted ? 'accepted' : 'rejected'}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('a rule that needs the checkout is enforced by the validator', () => {
  for (const [name, accepted, change] of CHECKOUT) {
    const errors = errorsOf(change);
    assert.equal(errors.length === 0, accepted, `${name}: ${errors.join('; ')}`);
  }
});

test('unknown fields inside a closed section are rejected', () => {
  for (const [section, change] of CLOSED_SECTIONS) {
    const errors = errorsOf(change);
    assert.ok(errors.some((e) => e.includes('unknown field') && e.includes(`${section}.typo`)), `${section}: ${errors.join('; ')}`);
  }
});
