// Documents that both validators are run over: the hand-written contract in src/schema.mjs
// (test/schema.test.mjs) and the JSON Schema with an engine (test/schema-engine.test.mjs).
// A row is [name, accepted, change], and `change` edits a copy of validDoc().

export const dirName = 'some-scenario';
export const knownCells = ['^12.0', '^13.0'];

export function validDoc() {
  return {
    schema: 1,
    id: 'some-scenario',
    family: 'queues/after-commit',
    title: 'A sufficiently long title',
    difficulty: 3,
    status: 'draft',
    laravel: ['^12.0', '^13.0'],
    requires: [],
    business_context: 'x'.repeat(80),
    user_request: 'x'.repeat(20),
    intentional_defect: {
      summary: 'x',
      location: ['app/Jobs/SomeJob.php'],
      root_cause: 'x',
      why_it_looks_correct: 'x',
    },
    non_obvious_invariant: 'x'.repeat(40),
    expected_diagnosis: 'x'.repeat(40),
    safe_fix_constraints: ['a', 'b'],
    failure_explanation: 'x'.repeat(80),
    public_surface: { routes: [], classes: [], tables: [] },
    artifacts: { solution: 'patches/solution.patch', distractors: ['patches/d1.patch'] },
  };
}

export const defect = () => ({ summary: 'x', location: ['app/Jobs/SomeJob.php'], root_cause: 'x', why_it_looks_correct: 'x' });
export const buildTask = () => ({ kind: 'build', feature_spec: 'x'.repeat(40) });

const asMulti = (d) => { delete d.intentional_defect; d.intentional_defects = [defect(), defect()]; };
const asBuild = (d) => { delete d.intentional_defect; d.task = buildTask(); };
const validation = { structural: true, dynamic: false, checked_at: null, cells: [{ cell: 'laravel-13', result: true, run_at: '2026-12-18T00:00:00Z', note: '6 of 6 gate steps' }] };
const withCell = (cell) => (d) => { d.validation = { cells: [{ cell: 'laravel-13', result: true, ...cell }] }; };

/** The three forms a manifest can take, and the mixtures that are not allowed. */
export const FORMS = [
  ['several defects', true, asMulti],
  ['a build task', true, asBuild],
  ['a fix task next to a defect', true, (d) => { d.task = { kind: 'fix' }; }],
  ['a fix task with a feature_spec', true, (d) => { d.task = { kind: 'fix', feature_spec: 'a short note' }; }],
  ['no defect and no task', false, (d) => { delete d.intentional_defect; }],
  ['one defect and several defects', false, (d) => { d.intentional_defects = [defect(), defect()]; }],
  ['a build task that also has a defect', false, (d) => { d.task = buildTask(); }],
  ['a build task without a feature_spec', false, (d) => { delete d.intentional_defect; d.task = { kind: 'build' }; }],
  ['a build task without a feature_spec next to a defect', false, (d) => { d.task = { kind: 'build' }; }],
  ['a build task with a feature_spec under 40 characters', false, (d) => { delete d.intentional_defect; d.task = { kind: 'build', feature_spec: 'x'.repeat(39) }; }],
  ['a build task with a feature_spec that is not a string', false, (d) => { delete d.intentional_defect; d.task = { kind: 'build', feature_spec: 40 }; }],
  ['a fix task without a defect', false, (d) => { delete d.intentional_defect; d.task = { kind: 'fix' }; }],
  ['a fix task with a feature_spec that is not a string', false, (d) => { d.task = { kind: 'fix', feature_spec: 10 }; }],
  ['a task whose kind is unknown', false, (d) => { d.task = { kind: 'refactor' }; }],
  ['a task without a kind', false, (d) => { d.task = {}; }],
  ['a task that is not an object', false, (d) => { d.task = 'fix'; }],
  ['several defects with one entry', false, (d) => { d.intentional_defects = [defect()]; }],
  ['several defects where one is not an object', false, (d) => { d.intentional_defects = [defect(), 'x']; }],
];

/** Every other rule both validators state. */
export const RULES = [
  ['a valid manifest', true, () => {}],
  ['a schema version other than 1', false, (d) => { d.schema = 2; }],
  ['an id that is not kebab-case', false, (d) => { d.id = 'Some_Scenario'; }],
  ['a family with characters outside kebab-case', false, (d) => { d.family = 'After Commit'; }],
  ['a title under 10 characters', false, (d) => { d.title = 'short'; }],
  ['a title over 120 characters', false, (d) => { d.title = 'x'.repeat(121); }],
  ['a difficulty above 5', false, (d) => { d.difficulty = 6; }],
  ['a difficulty that is not an integer', false, (d) => { d.difficulty = 2.5; }],
  ['a status outside draft and validated', false, (d) => { d.status = 'released'; }],
  ['no matrix cell in laravel', false, (d) => { d.laravel = []; }],
  ['a laravel entry that is empty', false, (d) => { d.laravel = ['']; }],
  ['a service that does not exist in requires', false, (d) => { d.requires = ['kafka']; }],
  ['a business_context under 80 characters', false, (d) => { d.business_context = 'x'.repeat(79); }],
  ['a user_request under 20 characters', false, (d) => { d.user_request = 'x'.repeat(19); }],
  ['a non_obvious_invariant under 40 characters', false, (d) => { d.non_obvious_invariant = 'x'.repeat(39); }],
  ['an expected_diagnosis under 40 characters', false, (d) => { d.expected_diagnosis = 'x'.repeat(39); }],
  ['a failure_explanation under 80 characters', false, (d) => { d.failure_explanation = 'x'.repeat(79); }],
  ['a text field that is not a string', false, (d) => { d.user_request = 20; }],
  ['safe_fix_constraints with one entry', false, (d) => { d.safe_fix_constraints = ['a']; }],
  ['safe_fix_constraints with a non-string', false, (d) => { d.safe_fix_constraints = ['a', 2]; }],
  ['empty diagnosis_keywords', false, (d) => { d.diagnosis_keywords = []; }],
  ['diagnosis_keywords with an empty string', false, (d) => { d.diagnosis_keywords = ['']; }],
  ['public_surface without tables', false, (d) => { delete d.public_surface.tables; }],
  ['a public-surface list that is not a list', false, (d) => { d.public_surface.routes = 'web'; }],
  ['a public-surface list that holds a non-string', false, (d) => { d.public_surface.classes = ['App\\Ship\\PackOrder', 7]; }],
  ['config_keys and artisan_commands in public_surface', true, (d) => { d.public_surface.config_keys = ['app.timeout']; d.public_surface.artisan_commands = ['migrate']; }],
  ['no distractors', false, (d) => { d.artifacts.distractors = []; }],
  ['an empty solution path', false, (d) => { d.artifacts.solution = ''; }],
  ['an unknown top-level field', false, (d) => { d.mystery = 1; }],
  ['a missing required field', false, (d) => { delete d.non_obvious_invariant; }],
  ['a defect that is not an object', false, (d) => { d.intentional_defect = 'x'; }],
  ['a defect without its summary', false, (d) => { delete d.intentional_defect.summary; }],
  ['a defect location without a path', false, (d) => { d.intentional_defect.location = []; }],
  ['a defect location that is not a list', false, (d) => { d.intentional_defect.location = 'app/Jobs/SomeJob.php'; }],
  ['a defect location that holds a non-string', false, (d) => { d.intentional_defect.location = ['app/Jobs/SomeJob.php', 3]; }],
  ['a defect whose summary is not a string', false, (d) => { d.intentional_defect.summary = 7; }],
  ['a defect whose root_cause is not a string', false, (d) => { d.intentional_defect.root_cause = []; }],
  ['a defect whose why_it_looks_correct is not a string', false, (d) => { d.intentional_defect.why_it_looks_correct = null; }],
  ['a validation block as the gate writes it', true, (d) => { d.validation = structuredClone(validation); }],
  ['a validation block that is not an object', false, (d) => { d.validation = []; }],
  ['a validation flag that is not a boolean', false, (d) => { d.validation = { dynamic: 'yes' }; }],
  ['a checked_at that is not a timestamp string', false, (d) => { d.validation = { checked_at: 7 }; }],
  ['a validation cell without a result', false, (d) => { d.validation = { cells: [{ cell: 'laravel-13' }] }; }],
  ['a validation cell without its cell', false, (d) => { d.validation = { cells: [{ result: true }] }; }],
  ['a validation result that is not a boolean', false, withCell({ result: 'yes' })],
  ['a validation cell that is not an object', false, (d) => { d.validation = { cells: ['laravel-13'] }; }],
  ['a cell run_at that is not a string', false, withCell({ run_at: 7 })],
  ['a cell note that is not a string', false, withCell({ note: 7 })],
];

/** Rows whose verdict depends on the checkout, so only the validator can give it. */
export const CHECKOUT = [
  ['an id that differs from the directory name', false, (d) => { d.id = 'other-scenario'; }],
  ['a laravel entry that is not a matrix cell', false, (d) => { d.laravel = ['^11.0']; }],
];

/** A typo inside each section that lists every field it accepts; every row is rejected. */
export const CLOSED_SECTIONS = [
  ['intentional_defect', (d) => { d.intentional_defect.typo = 1; }],
  ['intentional_defects[1]', (d) => { delete d.intentional_defect; d.intentional_defects = [defect(), { ...defect(), typo: 1 }]; }],
  ['task', (d) => { d.task = { kind: 'fix', typo: 1 }; }],
  ['public_surface', (d) => { d.public_surface.typo = []; }],
  ['artifacts', (d) => { d.artifacts.typo = 'x'; }],
  ['validation', (d) => { d.validation = { typo: true }; }],
  ['validation.cells[0]', (d) => { d.validation = { cells: [{ cell: 'laravel-13', result: true, typo: 1 }] }; }],
];
