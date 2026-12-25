import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../src/config.mjs';

const root = loadConfig()._root;
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

const BY_DIGEST = /@sha256:[0-9a-f]{64}$/;

/** Image references a Dockerfile builds on: the FROM image and the stages it copies from. */
function baseImages(dockerfile) {
  return [...dockerfile.matchAll(/^(?:FROM|COPY --from=)(\S+)/gm)].map((m) => m[1]);
}

/** The text of one service in docker-compose.yml: from its key to the next two-space-indented key. */
function serviceBlock(compose, name) {
  const start = compose.indexOf(`\n  ${name}:`);
  assert.ok(start >= 0, `docker-compose.yml has no service "${name}"`);
  const rest = compose.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}\S/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

/** Each job of a workflow file, with its text: from its two-space key to the next one. */
function jobBlocks(workflow) {
  const jobsAt = workflow.indexOf('\njobs:');
  assert.ok(jobsAt >= 0, 'the workflow has no jobs section');
  const jobs = workflow.slice(jobsAt);
  const starts = [...jobs.matchAll(/^ {2}([A-Za-z0-9_-]+):\s*$/gm)];
  return starts.map((m, i) => [m[1], jobs.slice(m.index, starts[i + 1]?.index)]);
}

test('every image the bench image builds on is pinned by digest, with its tag kept', () => {
  const images = baseImages(read('docker/Dockerfile'));
  assert.ok(images.length >= 3, 'expected the php, composer and node images');
  for (const ref of images) {
    assert.match(ref, /^[a-z0-9/_.-]+:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}$/, `${ref} is not <name>:<tag>@sha256:<digest>`);
  }
});

test('what is installed on top of the base images is pinned to an exact version through a build argument', () => {
  const dockerfile = read('docker/Dockerfile');
  for (const [name, install] of [
    ['PECL_REDIS_VERSION', /pecl install redis-\$\{PECL_REDIS_VERSION\}/],
    ['CODEX_VERSION', /npm install -g @openai\/codex@\$\{CODEX_VERSION\}/],
  ]) {
    const value = dockerfile.match(new RegExp(`^ARG ${name}=(\\S+)$`, 'm'))?.[1];
    assert.ok(value, `${name} must be declared as a build argument`);
    assert.match(value, /^\d+\.\d+\.\d+$/, `${name}=${value} is not an exact version`);
    assert.match(dockerfile, install, `${name} is declared but not used by the install line`);
  }
});

test('the bench image declares a non-root user and compose runs the service as it, overridable by uid and gid', () => {
  const dockerfile = read('docker/Dockerfile');
  const users = [...dockerfile.matchAll(/^USER\s+(\S+)/gm)].map((m) => m[1]);
  assert.equal(users.at(-1), 'bench', 'the last USER instruction must be the unprivileged bench user');

  const bench = serviceBlock(read('docker-compose.yml'), 'bench');
  assert.match(bench, /user: "\$\{BENCH_UID:-\d+\}:\$\{BENCH_GID:-\d+\}"/);
  assert.match(bench, /BENCH_UID: "\$\{BENCH_UID:-\d+\}"/, 'the image must be built for the same uid it runs as');
  assert.match(bench, /BENCH_GID: "\$\{BENCH_GID:-\d+\}"/);
});

test('every compose image is pinned by digest, and a Redis service is healthy only once it is usable', () => {
  const compose = read('docker-compose.yml');
  const images = [...compose.matchAll(/^\s*image:\s*(\S+)/gm)].map((m) => m[1]);
  assert.ok(images.length >= 4);
  for (const ref of images) assert.match(ref, BY_DIGEST, `${ref} is not pinned by digest`);

  // `docker compose up --wait` returns when every service is healthy, so a healthcheck
  // must fail for as long as the service cannot do its job.
  const healthcheck = (service) => serviceBlock(compose, service).match(/healthcheck:\s*\n((?:\s+\S.*\n?)*)/)?.[1] ?? '';
  assert.match(healthcheck('redis'), /test:\s*\[[^\]]*"CMD"[^\]]*"redis-cli"[^\]]*"ping"/, 'redis must be healthy once it answers ping');

  const formed = /test:\s*\[\s*"CMD-SHELL"\s*,\s*"redis-cli cluster info \| grep -q 'cluster_state:ok'"\s*\]/;
  for (const node of ['redis-1', 'redis-2', 'redis-3']) {
    assert.match(healthcheck(node), formed, `${node} must be healthy only once the cluster reports ok: a node that answers ping is not usable yet`);
  }
  // … which is why the init job cannot wait for the nodes to be healthy: it is what makes them so.
  assert.doesNotMatch(serviceBlock(compose, 'redis-cluster-init'), /service_healthy/, 'redis-cluster-init waiting for healthy nodes is a deadlock');
});

test('the bench container sees the committed gate reports, which the var volume hides', () => {
  const bench = serviceBlock(read('docker-compose.yml'), 'bench');
  const mounts = [...bench.matchAll(/^\s+- (\S+):(\S+)$/gm)].map((m) => [m[1], m[2]]);
  assert.ok(
    mounts.some(([source, target]) => source === './var/gate-reports' && target === '/app/var/gate-reports'),
    './var/gate-reports must be mounted at /app/var/gate-reports: `bench report`, and the test that compares its output with the README, read the evidence there',
  );
});

test('the workflow builds the bench image and runs in it what contributors run', () => {
  const job = jobBlocks(read('.github/workflows/benchmark.yml')).find(([, block]) => /docker compose build bench/.test(block));
  assert.ok(job, 'no job runs `docker compose build bench`: the image the README tells contributors to use is never built in CI');

  const [name, block] = job;
  for (const [command, what] of [
    [/npm run docker:test/, 'the container test run CONTRIBUTING documents'],
    [/validate --dynamic --scenario \S+/, "one scenario of the gate, on the image's own PHP"],
    [/id -u\)" != 0/, 'a check that the container does not run as root'],
    [/BENCH_UID/, 'the ids that own the checkout, as the README tells Linux users: with the default ids the checkout is not writable from the container, and `npm ci` cannot create node_modules'],
  ]) {
    assert.match(block, command, `the image job "${name}" must contain ${what}`);
  }
  assert.match(block, /timeout-minutes:\s*\d+/, `the image job "${name}" needs a timeout`);
});
