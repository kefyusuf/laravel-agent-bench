import { test, beforeEach, afterEach } from 'node:test';
import { buildJudgePrompt, parseJudgeVerdict, scoreDiagnosis } from '../src/prompt.mjs';
import { runDiagnose } from '../src/diagnose.mjs';
import { makeGradeFixture } from './helpers.grade-fixture.mjs';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const doc = { expected_diagnosis: 'Dispatches must be deferred with afterCommit so the queue only sees committed work.' };

let fx;

beforeEach(() => {
  fx = makeGradeFixture();
});

afterEach(() => {
  fx.cleanup();
});

/** An agent that leaves a mark outside the workspace, which a finished run removes. */
function agentThatLeaves(mark) {
  const script = path.join(fx.root, 'agent-marks.cjs');
  writeFileSync(script, `require('fs').writeFileSync(require('path').join(__dirname, ${JSON.stringify(mark)}), 'x');\n`);
  return `node "${script}" {{workspace}} {{prompt}}`;
}

test('runDiagnose ends as an error, and does not start the agent, when the scenario has no diagnosis keywords', () => {
  const r = runDiagnose({ cfg: fx.cfg, scenario: fx.scenario, cell: fx.cell, workspacesRoot: fx.workspacesRoot, agentCmd: agentThatLeaves('agent-ran') });

  assert.equal(r.verdict, 'error');
  assert.match(r.error, /no diagnosis_keywords/);
  assert.equal(r.agent, null);
  assert.equal(existsSync(path.join(fx.root, 'agent-ran')), false, 'the agent must not run when its diagnosis cannot be scored');
});

test('runDiagnose grades a diagnosis that names the mechanism', () => {
  const scenario = { ...fx.scenario, doc: { ...fx.scenario.doc, diagnosis_keywords: ['aftercommit'] } };
  const script = path.join(fx.root, 'agent-diagnoses.cjs');
  writeFileSync(script, "console.log('<diagnosis>Dispatches must use afterCommit.</diagnosis>');\n");

  const r = runDiagnose({ cfg: fx.cfg, scenario, cell: fx.cell, workspacesRoot: fx.workspacesRoot, agentCmd: `node "${script}" {{workspace}} {{prompt}}` });

  assert.equal(r.verdict, 'diagnosis-pass');
  assert.deepEqual(r.matched, ['aftercommit']);
});

test('buildJudgePrompt embeds ground truth and diagnosis, never the fix keywords list', () => {
  const p = buildJudgePrompt(doc, 'The dispatch runs before the transaction commits.');
  assert.ok(p.includes('known root cause'));
  assert.ok(p.includes('afterCommit so the queue only sees committed work'));
  assert.ok(p.includes('<diagnosis>'));
  assert.ok(p.includes('"verdict"'));
});

test('parseJudgeVerdict extracts the JSON verdict from chatty output', () => {
  const out = [
    'Thinking about the diagnosis...',
    'I will grade it now.',
    '{"verdict": "correct", "reasons": "Identifies the afterCommit deferral precisely."}',
    'Done grading.',
  ].join('\n');
  assert.deepEqual(parseJudgeVerdict(out), {
    verdict: 'correct',
    reasons: 'Identifies the afterCommit deferral precisely.',
  });
});

test('parseJudgeVerdict returns null when no verdict JSON is present', () => {
  assert.equal(parseJudgeVerdict('no json here'), null);
});

test('scoreDiagnosis OR-matches keywords inside the diagnosis tags', () => {
  const out = '<diagnosis>The dispatch is not deferred; use afterCommit.</diagnosis>';
  const s = scoreDiagnosis(out, ['aftercommit', 'queue worker']);
  assert.equal(s.pass, true);
  assert.deepEqual(s.matched, ['aftercommit']);
  assert.deepEqual(s.missing, ['queue worker']);
});
