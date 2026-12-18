import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(repoRoot, 'bin', 'bench.mjs');

function runCli(args) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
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
