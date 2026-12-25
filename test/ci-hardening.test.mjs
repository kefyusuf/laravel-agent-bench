import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../src/config.mjs';
import { jobBlocks, read, workflowFiles } from './helpers.workflow.mjs';

const root = loadConfig()._root;

/** The lines under a key, up to the next line indented no deeper than the key. */
function block(text, key, indent) {
  const lines = text.split('\n');
  const at = lines.indexOf(`${' '.repeat(indent)}${key}:`);
  assert.ok(at >= 0, `"${key}:" is missing`);
  const body = [];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() !== '' && line.search(/\S/) <= indent) break;
    body.push(line);
  }
  return body.map((line) => line.trim()).filter(Boolean);
}

/** Each step of a job's text: from one list item to the next. */
function steps(job) {
  const lines = job.split('\n');
  const starts = lines.flatMap((line, i) => (/^ {6}- /.test(line) ? [i] : []));
  return starts.map((at, i) => lines.slice(at, starts[i + 1] ?? lines.length).join('\n'));
}

test('every workflow asks for nothing beyond read access to the repository', () => {
  for (const file of workflowFiles()) {
    const text = read(`.github/workflows/${file}`);
    assert.deepEqual(block(text, 'permissions', 0), ['contents: read'], `${file}: the top-level permissions must be exactly "contents: read"`);
    for (const [name, job] of jobBlocks(text)) {
      if (/^ {4}permissions:/m.test(job)) {
        assert.deepEqual(block(job, 'permissions', 4), ['contents: read'], `${file}, job ${name}: a job must not widen the token's rights`);
      }
    }
  }
});

test('every action is pinned to a full commit SHA, with its release in a trailing comment', () => {
  for (const file of workflowFiles()) {
    const uses = [...read(`.github/workflows/${file}`).matchAll(/^\s*(?:- )?uses:\s*(.+)$/gm)].map((m) => m[1].trim());
    assert.ok(uses.length > 0, `${file}: expected at least one action`);
    for (const ref of uses) {
      assert.match(ref, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[^\s@#]+)?@[0-9a-f]{40}\s+#\s+v?\d[\w.-]*\s*$/, `${file}: "${ref}" must be <action>@<40-character commit SHA> with "# v<release>" behind it`);
    }
  }
});

test('every job has a timeout, and a newer run cancels the one in progress except on main', () => {
  for (const file of workflowFiles()) {
    const text = read(`.github/workflows/${file}`);
    for (const [name, job] of jobBlocks(text)) {
      assert.match(job, /^ {4}timeout-minutes:\s*\d+\s*$/m, `${file}, job ${name}: set timeout-minutes; without it a job may run for six hours`);
    }
    const concurrency = block(text, 'concurrency', 0);
    assert.ok(concurrency.some((line) => /^group:\s*\$\{\{.*\}\}$/.test(line)), `${file}: the concurrency group must be set`);
    assert.ok(
      concurrency.includes("cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}"),
      `${file}: cancel the superseded run on every ref except main`,
    );
  }
});

test('no checkout leaves the token in the repository it checked out', () => {
  for (const file of workflowFiles()) {
    for (const [name, job] of jobBlocks(read(`.github/workflows/${file}`))) {
      for (const step of steps(job).filter((s) => /^ {6}- uses: actions\/checkout@/.test(s))) {
        assert.match(step, /^\s+persist-credentials:\s*false\s*$/m, `${file}, job ${name}: a checkout step must set persist-credentials: false`);
      }
    }
  }
});

/** Each update entry of dependabot.yml, with the directory it points at. */
function dependabotEntries(text) {
  return text.split(/^ {2}- /m).slice(1).map((entry) => ({
    ecosystem: entry.match(/^package-ecosystem:\s*(\S+)/)?.[1],
    directory: entry.match(/^ {4}directory:\s*(\S+)/m)?.[1],
  }));
}

test('Dependabot watches every ecosystem the repository pins, in the directory where it is pinned', () => {
  const entries = dependabotEntries(read('.github/dependabot.yml'));
  // Dependabot reads one directory per entry and does not descend into subdirectories, so an
  // entry only watches something when its directory is where the file is.
  const pinned = [];
  if (workflowFiles().length > 0) pinned.push(['github-actions', null]);
  if (existsSync(path.join(root, 'docker/Dockerfile'))) pinned.push(['docker', '/' + path.dirname('docker/Dockerfile')]);
  if (existsSync(path.join(root, 'docker-compose.yml'))) pinned.push(['docker-compose', '/']);
  if (existsSync(path.join(root, 'package-lock.json'))) pinned.push(['npm', '/']);
  assert.ok(pinned.length > 0, 'nothing is pinned, so nothing needs watching');
  for (const [ecosystem, directory] of pinned) {
    const watched = entries.some((entry) => entry.ecosystem === ecosystem && (directory === null || entry.directory === directory));
    assert.ok(watched, `.github/dependabot.yml has no ${ecosystem} entry${directory === null ? '' : ` for directory ${directory}`}: Dependabot would not update the ${ecosystem} pins`);
  }
});
