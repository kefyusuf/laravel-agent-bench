import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(repoRoot, 'bin', 'bench.mjs');

function runCli(args) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
}

/** Copy a default-cohort scenario under an id that exists nowhere in the default cohort. */
function makePrivateScenario(dir, { difficulty } = {}) {
  const scenariosDir = path.join(dir, 'scenarios');
  const scenarioDir = path.join(scenariosDir, 'queues', 'private-copy');
  cpSync(path.join(repoRoot, 'scenarios', 'queues', 'double-refund'), scenarioDir, { recursive: true });
  const manifestPath = path.join(scenarioDir, 'scenario.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.id = 'private-copy';
  manifest.family = 'queues/private';
  manifest.user_request = 'Private cohort marker request: verify the settlement pipeline end to end.';
  if (difficulty !== undefined) manifest.difficulty = difficulty;
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return { scenariosDir, marker: manifest.user_request };
}

test('validate --out writes the same report that --json prints', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bench-cli-'));
  try {
    const outFile = path.join(dir, 'report.json');
    const res = runCli(['validate', '--scenario', 'rate-limiter-missing-key', '--json', '--out', outFile]);

    assert.equal(res.status, 0, res.stderr);
    const printed = JSON.parse(res.stdout);
    assert.equal(printed.length, 1);
    assert.equal(printed[0].scenario, 'rate-limiter-missing-key');
    assert.ok(existsSync(outFile), '--out file must be written');
    assert.deepEqual(JSON.parse(readFileSync(outFile, 'utf8')), printed);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('validate --out writes the report even when the gate fails', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bench-cli-'));
  try {
    // a scenario whose solution patch artifact is missing fails the structural gate
    const scenariosDir = path.join(dir, 'scenarios');
    const scenarioDir = path.join(scenariosDir, 'queues', 'broken-copy');
    cpSync(path.join(repoRoot, 'scenarios', 'queues', 'double-refund'), scenarioDir, { recursive: true });
    const manifestPath = path.join(scenarioDir, 'scenario.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.id = 'broken-copy';
    manifest.family = 'queues/broken';
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    rmSync(path.join(scenarioDir, 'patches', 'solution.patch'));
    const outFile = path.join(dir, 'report.json');

    const res = runCli(['validate', '--scenario', 'broken-copy', '--scenarios-dir', scenariosDir, '--json', '--out', outFile]);

    assert.equal(res.status, 1);
    assert.ok(existsSync(outFile), '--out file must be written when the gate fails');
    const [entry] = JSON.parse(readFileSync(outFile, 'utf8'));
    assert.equal(entry.scenario, 'broken-copy');
    assert.equal(entry.structural, false);
    assert.ok(entry.errors.some((e) => e.includes('missing patch artifact')), entry.errors.join('\n'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('materialize --scenarios-dir materializes a scenario from a private cohort', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bench-cli-'));
  try {
    const { scenariosDir, marker } = makePrivateScenario(dir);
    const out = path.join(dir, 'ws');
    const res = runCli(['materialize', '--scenario', 'private-copy', '--scenarios-dir', scenariosDir, '--out', out]);

    assert.equal(res.status, 0, res.stderr);
    assert.ok(readFileSync(path.join(out, 'PROMPT.md'), 'utf8').includes(marker), 'prompt must come from the private manifest');
    assert.ok(existsSync(path.join(out, 'app', 'Jobs', 'SettleSubscriptionJob.php')), 'snapshot must come from the private scenario');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('prompt --scenarios-dir prints the prompt of a private scenario', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bench-cli-'));
  try {
    const { scenariosDir, marker } = makePrivateScenario(dir);
    const res = runCli(['prompt', '--scenario', 'private-copy', '--scenarios-dir', scenariosDir]);

    assert.equal(res.status, 0, res.stderr);
    assert.ok(res.stdout.includes(marker), 'prompt must come from the private manifest');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('list --scenarios-dir lists only the private cohort', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bench-cli-'));
  try {
    const { scenariosDir } = makePrivateScenario(dir);
    const res = runCli(['list', '--scenarios-dir', scenariosDir, '--json']);

    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(JSON.parse(res.stdout).map((s) => s.id), ['private-copy']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('report --scenarios-dir reads difficulty from the private cohort', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bench-cli-'));
  try {
    // the source scenario is difficulty 4; the private copy declares 1 so the
    // column can only come from the private manifest
    const { scenariosDir } = makePrivateScenario(dir, { difficulty: 1 });
    const evidenceDir = path.join(dir, 'evidence');
    mkdirSync(evidenceDir, { recursive: true });
    writeFileSync(path.join(evidenceDir, 'agent-run-zeta-private-copy.json'), JSON.stringify([{ scenario: 'private-copy', verdict: 'pass' }]));
    const outFile = path.join(dir, 'table.md');

    const res = runCli(['report', '--dir', evidenceDir, '--scenarios-dir', scenariosDir, '--out', outFile, '--quiet']);

    assert.equal(res.status, 0, res.stderr);
    const table = readFileSync(outFile, 'utf8');
    assert.ok(table.includes('| Scenario | difficulty | zeta |'), table);
    assert.ok(table.includes('| private-copy | 1 | ✅ pass |'), table);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
