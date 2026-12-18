import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SERVICES, runPreflight } from '../src/preflight.mjs';
import { validateScenarioDocument } from '../src/schema.mjs';

/** A stand-in for the PHP probe: it records the checks it is given and answers what it is told to. */
function fakeProbe(stdout = '[]', outcome = {}) {
  const calls = [];
  const spawn = (php, args, options) => {
    calls.push({ php, args, checks: JSON.parse(options.input) });
    return { status: 0, stdout, stderr: '', ...outcome };
  };
  return { spawn, calls };
}

function manifest(requires) {
  return {
    schema: 1,
    id: 'some-scenario',
    family: 'queues/after-commit',
    title: 'A sufficiently long title',
    difficulty: 3,
    status: 'draft',
    laravel: ['^13.0'],
    requires,
    business_context: 'x'.repeat(80),
    user_request: 'x'.repeat(20),
    intentional_defect: { summary: 'x', location: ['app/Jobs/SomeJob.php'], root_cause: 'x', why_it_looks_correct: 'x' },
    non_obvious_invariant: 'x'.repeat(40),
    expected_diagnosis: 'x'.repeat(40),
    safe_fix_constraints: ['a', 'b'],
    failure_explanation: 'x'.repeat(80),
    public_surface: { routes: [], classes: [], tables: [] },
    artifacts: { solution: 'patches/solution.patch' },
  };
}

test('a scenario that requires nothing starts no probe', () => {
  const probe = fakeProbe();
  assert.deepEqual(runPreflight([], { env: {}, spawn: probe.spawn }), { ok: true, checks: [], problems: [] });
  assert.equal(probe.calls.length, 0);
});

test('the probe runs once, with the PHP that grades, and gets one check per concern', () => {
  const probe = fakeProbe();
  const r = runPreflight(['redis', 'redis-cluster'], { env: {}, php: '/usr/local/bin/php', spawn: probe.spawn });
  assert.equal(r.ok, true);
  assert.equal(probe.calls.length, 1);
  assert.equal(probe.calls[0].php, '/usr/local/bin/php');
  assert.deepEqual(probe.calls[0].checks, [
    { service: 'redis', extension: 'redis' },
    { service: 'redis', endpoint: 'redis:6379', probe: 'ping' },
    { service: 'redis-cluster', extension: 'redis' },
    { service: 'redis-cluster', endpoint: 'redis-1:6379', probe: 'cluster' },
    { service: 'redis-cluster', endpoint: 'redis-2:6379', probe: 'cluster' },
    { service: 'redis-cluster', endpoint: 'redis-3:6379', probe: 'cluster' },
  ]);
});

test('the probe uses BENCH_PHP, the binary phpunit runs with', () => {
  const probe = fakeProbe();
  runPreflight(['redis'], { env: { BENCH_PHP: '/opt/php/bin/php' }, spawn: probe.spawn });
  assert.equal(probe.calls[0].php, '/opt/php/bin/php');
  assert.equal(probe.calls[0].args[0], '-r');
});

test('endpoints come from the environment and otherwise are the compose service names', () => {
  const native = fakeProbe();
  runPreflight(['redis', 'redis-cluster'], {
    env: { REDIS_RACE_HOST: '127.0.0.1:16382', REDIS_SEEDS: '127.0.0.1:16379,127.0.0.1:16380,127.0.0.1:16381' },
    spawn: native.spawn,
  });
  assert.deepEqual(native.calls[0].checks.filter((c) => c.endpoint).map((c) => c.endpoint), [
    '127.0.0.1:16382',
    '127.0.0.1:16379',
    '127.0.0.1:16380',
    '127.0.0.1:16381',
  ]);

  const compose = fakeProbe();
  runPreflight(['redis', 'redis-cluster'], { env: {}, spawn: compose.spawn });
  assert.deepEqual(compose.calls[0].checks.filter((c) => c.endpoint).map((c) => c.endpoint), [
    'redis:6379',
    'redis-1:6379',
    'redis-2:6379',
    'redis-3:6379',
  ]);
});

// The table docs/README.md documents. A value with nothing to check starts no probe.
test('each value a manifest may require maps to a check', () => {
  const expected = {
    redis: [{ extension: 'redis' }, { endpoint: 'redis:6379', probe: 'ping' }],
    'redis-cluster': [
      { extension: 'redis' },
      { endpoint: 'redis-1:6379', probe: 'cluster' },
      { endpoint: 'redis-2:6379', probe: 'cluster' },
      { endpoint: 'redis-3:6379', probe: 'cluster' },
    ],
    mysql: [{ extension: 'pdo_mysql' }],
    postgres: [{ extension: 'pdo_pgsql' }],
    sqlite: [{ extension: 'pdo_sqlite' }],
    network: [],
  };
  assert.deepEqual(Object.keys(SERVICES).sort(), Object.keys(expected).sort());
  for (const [service, checks] of Object.entries(expected)) {
    const probe = fakeProbe();
    runPreflight([service], { env: {}, spawn: probe.spawn });
    assert.deepEqual(probe.calls[0]?.checks ?? [], checks.map((c) => ({ service, ...c })), service);
  }
});

test('problems found by the probe name the service and say how to start it', () => {
  const probe = fakeProbe(JSON.stringify([
    { service: 'redis', problem: '127.0.0.1:16382 is not reachable (Connection refused)' },
  ]));
  const r = runPreflight(['redis'], { env: {}, spawn: probe.spawn });
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems, ['redis: 127.0.0.1:16382 is not reachable (Connection refused)']);
  assert.match(r.error, /requires "redis" is not satisfied: redis: 127\.0\.0\.1:16382 is not reachable/);
  assert.match(r.error, /Start it with: docker compose --profile redis up -d --wait redis$/);
});

test('a probe that cannot run is an error, never a pass', () => {
  const phpMissing = fakeProbe('', { status: null, error: { code: 'ENOENT', message: 'spawn php ENOENT' } });
  assert.match(runPreflight(['redis'], { env: {}, spawn: phpMissing.spawn }).error, /PHP/);

  const crashed = fakeProbe('', { status: 255, stderr: 'PHP Parse error: syntax error' });
  assert.match(runPreflight(['redis'], { env: {}, spawn: crashed.spawn }).error, /PHP Parse error/);

  const unreadable = fakeProbe('not json');
  assert.match(runPreflight(['redis'], { env: {}, spawn: unreadable.spawn }).error, /service check/);

  // an array, but not of { service, problem }
  const wrongShape = fakeProbe(JSON.stringify(['redis: not reachable']));
  const r = runPreflight(['redis'], { env: {}, spawn: wrongShape.spawn });
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems, []);
  assert.match(r.error, /the service check could not run/);

  for (const spawn of [phpMissing.spawn, crashed.spawn, unreadable.spawn, wrongShape.spawn]) {
    assert.equal(runPreflight(['redis'], { env: {}, spawn }).ok, false);
  }
});

test('the manifest validator accepts exactly the values that have a check', () => {
  const opts = { dirName: 'some-scenario', knownCells: ['^13.0'] };
  assert.deepEqual(validateScenarioDocument(manifest(Object.keys(SERVICES)), opts), []);
  const errors = validateScenarioDocument(manifest(['mongodb']), opts);
  assert.ok(errors.some((e) => e.includes('mongodb')), errors.join('\n'));
});
