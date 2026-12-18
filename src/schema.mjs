import path from 'node:path';
import { SERVICES } from './preflight.mjs';

/**
 * Fields every manifest carries, whichever form it takes. The schema lists the same ones
 * as required; a defect or a build task is required on top, see the forms check below.
 */
export const REQUIRED_FIELDS = [
  'schema', 'id', 'family', 'title', 'difficulty', 'status', 'laravel', 'requires',
  'business_context', 'user_request',
  'non_obvious_invariant',
  'expected_diagnosis', 'safe_fix_constraints', 'failure_explanation', 'public_surface', 'artifacts',
];

/**
 * Sections of the manifest that list every field they accept, keyed by manifest path.
 * Any other field in one of them is rejected as a typo. The JSON Schema closes the same
 * sections, and test/schema-conformance.test.mjs checks that both list the same fields.
 */
export const CLOSED_SECTIONS = {
  intentional_defect: ['summary', 'location', 'root_cause', 'why_it_looks_correct'],
  'intentional_defects[]': ['summary', 'location', 'root_cause', 'why_it_looks_correct'],
  task: ['kind', 'feature_spec'],
  public_surface: ['routes', 'classes', 'config_keys', 'tables', 'artisan_commands'],
  artifacts: ['solution', 'distractors'],
  validation: ['structural', 'dynamic', 'checked_at', 'cells'],
  'validation.cells[]': ['cell', 'result', 'run_at', 'note'],
};

/**
 * The contract for a parsed scenario.json, run by `bench validate`. schema/scenario.schema.json
 * mirrors it for editors and tooling.
 * Returns a list of human-readable error strings; empty list = valid.
 */
export function validateScenarioDocument(doc, { dirName, knownCells }) {
  const errors = [];
  const fail = (msg) => errors.push(msg);

  const req = (cond, msg) => {
    if (!cond) fail(msg);
  };

  req(doc && typeof doc === 'object' && !Array.isArray(doc), 'document must be a JSON object');
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return errors;

  for (const key of REQUIRED_FIELDS) {
    req(doc[key] !== undefined, `missing required field "${key}"`);
  }
  // single-defect OR multi-defect manifest, OR a build task; never both defect kinds
  req(doc.intentional_defect !== undefined || doc.intentional_defects !== undefined || doc.task?.kind === 'build',
    'missing required field "intentional_defect" (or "intentional_defects", or task.kind = "build")');

  const allowed = new Set(REQUIRED_FIELDS);
  for (const key of Object.keys(doc)) {
    req(allowed.has(key) || ['validation', 'diagnosis_keywords', 'intentional_defect', 'intentional_defects', 'task'].includes(key),
      `unknown field "${key}"`);
  }

  if (doc.diagnosis_keywords !== undefined) {
    req(Array.isArray(doc.diagnosis_keywords) && doc.diagnosis_keywords.length >= 1
      && doc.diagnosis_keywords.every((k) => typeof k === 'string' && k.length > 0),
    '"diagnosis_keywords" must be a non-empty array of non-empty strings');
  }

  if (doc.schema !== undefined) req(doc.schema === 1, '"schema" must be 1');
  if (doc.id !== undefined) {
    req(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(doc.id), '"id" must be kebab-case');
    req(doc.id === dirName, `"id" ("${doc.id}") must equal directory name ("${dirName}")`);
  }
  if (doc.family !== undefined) {
    req(/^[a-z0-9-]+(\/[a-z0-9-]+)?$/.test(doc.family), '"family" must look like "area/name"');
  }
  if (doc.title !== undefined) {
    req(typeof doc.title === 'string' && doc.title.length >= 10 && doc.title.length <= 120,
      '"title" must be a string of 10..120 chars');
  }
  if (doc.difficulty !== undefined) {
    req(Number.isInteger(doc.difficulty) && doc.difficulty >= 1 && doc.difficulty <= 5,
      '"difficulty" must be an integer 1..5');
  }
  if (doc.status !== undefined) req(doc.status === 'draft' || doc.status === 'validated', '"status" must be draft|validated');
  if (doc.laravel !== undefined) {
    req(Array.isArray(doc.laravel) && doc.laravel.length >= 1, '"laravel" must be a non-empty array');
    if (Array.isArray(doc.laravel)) {
      for (const v of doc.laravel) {
        req(knownCells.includes(v), `"laravel" entry "${v}" is not a bench.json matrix cell`);
      }
    }
  }
  if (doc.requires !== undefined) {
    // Every value here has a service check in src/preflight.mjs; there is no other list.
    const known = Object.keys(SERVICES);
    const unknown = Array.isArray(doc.requires) ? doc.requires.filter((r) => !known.includes(r)) : null;
    req(unknown !== null && unknown.length === 0,
      `"requires" entries must be one of ${known.join(', ')}${unknown?.length ? `; not recognised: ${unknown.join(', ')}` : ''}`);
  }

  const strMin = (v, name, min) => req(typeof v === 'string' && v.length >= min, `"${name}" must be a string of at least ${min} chars`);
  strMin(doc.business_context, 'business_context', 80);
  strMin(doc.user_request, 'user_request', 20);
  strMin(doc.non_obvious_invariant, 'non_obvious_invariant', 40);
  strMin(doc.expected_diagnosis, 'expected_diagnosis', 40);
  strMin(doc.failure_explanation, 'failure_explanation', 80);

  const noUnknownFields = (obj, section, where) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    for (const key of Object.keys(obj)) {
      if (!CLOSED_SECTIONS[section].includes(key)) fail(`unknown field "${where}.${key}"`);
    }
  };

  if (doc.intentional_defect !== undefined) {
    const d = doc.intentional_defect;
    req(d && typeof d === 'object' && !Array.isArray(d), '"intentional_defect" must be an object');
    if (d && typeof d === 'object') {
      noUnknownFields(d, 'intentional_defect', 'intentional_defect');
      for (const k of ['summary', 'location', 'root_cause', 'why_it_looks_correct']) {
        req(d[k] !== undefined, `intentional_defect.${k} is required`);
      }
      req(Array.isArray(d.location) && d.location.length >= 1 && d.location.every((x) => typeof x === 'string'),
        'intentional_defect.location must be a non-empty array of strings');
    }
  }

  // multi-defect scenarios: intentional_defects (array) XOR intentional_defect (single)
  if (doc.intentional_defects !== undefined) {
    req(!Array.isArray(doc) && Array.isArray(doc.intentional_defects) && doc.intentional_defects.length >= 2,
      '"intentional_defects" must be an array of at least 2 defect objects');
    if (Array.isArray(doc.intentional_defects)) {
      for (const [i, d] of doc.intentional_defects.entries()) {
        req(d && typeof d === 'object', `intentional_defects[${i}] must be an object`);
        noUnknownFields(d, 'intentional_defects[]', `intentional_defects[${i}]`);
        for (const k of ['summary', 'location', 'root_cause', 'why_it_looks_correct']) {
          req(d[k] !== undefined, `intentional_defects[${i}].${k} is required`);
        }
        req(Array.isArray(d.location) && d.location.length >= 1,
          `intentional_defects[${i}].location must be a non-empty array of strings`);
      }
    }
  }
  if (doc.intentional_defect !== undefined && doc.intentional_defects !== undefined) {
    fail('use either "intentional_defect" or "intentional_defects", not both');
  }

  // build tasks: no defect, a feature specification instead
  if (doc.task !== undefined) {
    req(doc.task && typeof doc.task === 'object' && !Array.isArray(doc.task), '"task" must be an object');
    if (doc.task && typeof doc.task === 'object') {
      noUnknownFields(doc.task, 'task', 'task');
      req(doc.task.kind === 'fix' || doc.task.kind === 'build', 'task.kind must be "fix" or "build"');
      if (doc.task.kind === 'build') {
        req(typeof doc.task.feature_spec === 'string' && doc.task.feature_spec.length >= 40,
          'task.feature_spec (>= 40 chars) is required for build tasks');
      }
    }
    if (doc.task.kind === 'build') {
      req(doc.intentional_defect === undefined && doc.intentional_defects === undefined,
        'build tasks must not declare intentional_defect(s)');
    }
  }

  if (doc.safe_fix_constraints !== undefined) {
    req(Array.isArray(doc.safe_fix_constraints) && doc.safe_fix_constraints.length >= 2
      && doc.safe_fix_constraints.every((s) => typeof s === 'string'),
    '"safe_fix_constraints" must be an array of at least 2 strings');
  }

  if (doc.public_surface !== undefined) {
    const p = doc.public_surface;
    req(p && typeof p === 'object', '"public_surface" must be an object');
    if (p && typeof p === 'object') {
      for (const k of ['routes', 'classes', 'tables']) {
        req(Array.isArray(p[k]), `public_surface.${k} must be an array`);
      }
      for (const k of ['config_keys', 'artisan_commands']) {
        if (p[k] !== undefined) req(Array.isArray(p[k]), `public_surface.${k} must be an array`);
      }
      noUnknownFields(p, 'public_surface', 'public_surface');
    }
  }

  if (doc.artifacts !== undefined) {
    const a = doc.artifacts;
    req(a && typeof a === 'object', '"artifacts" must be an object');
    if (a && typeof a === 'object') {
      req(typeof a.solution === 'string' && a.solution.length > 0, 'artifacts.solution is required');
      if (a.distractors !== undefined) {
        req(Array.isArray(a.distractors) && a.distractors.length >= 1
          && a.distractors.every((s) => typeof s === 'string'),
        'artifacts.distractors must be an array of at least 1 path string');
      }
      noUnknownFields(a, 'artifacts', 'artifacts');
    }
  }

  if (doc.validation !== undefined) {
    const v = doc.validation;
    req(v && typeof v === 'object', '"validation" must be an object');
    noUnknownFields(v, 'validation', 'validation');
    if (v && Array.isArray(v.cells)) {
      v.cells.forEach((cell, i) => noUnknownFields(cell, 'validation.cells[]', `validation.cells[${i}]`));
    }
  }

  return errors;
}

/** Map a PHP FQCN in App\ or Database\ namespace to its expected workspace path. */
export function classToWorkspacePath(fqcn) {
  if (fqcn.startsWith('App\\')) {
    return path.join('app', ...fqcn.slice(4).split('\\')) + '.php';
  }
  if (fqcn.startsWith('Database\\Factories\\')) {
    return path.join('database', 'factories', ...fqcn.slice(18).split('\\')) + '.php';
  }
  return null;
}
