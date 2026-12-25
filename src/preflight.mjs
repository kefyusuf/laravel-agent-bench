import { spawnSync } from 'node:child_process';
import { tail } from './phpunit.mjs';

/**
 * What a `requires` entry in a scenario manifest means for the machine that grades it:
 * the PHP extension the tests need, the endpoints that must answer, and how to start the
 * service. src/schema.mjs accepts no `requires` value that is missing here.
 */
export const SERVICES = {
  redis: {
    extension: 'redis',
    endpoints: { env: 'REDIS_RACE_HOST', default: 'redis:6379' },
    probe: 'ping',
    help: 'docker compose --profile redis up -d --wait redis',
  },
  'redis-cluster': {
    extension: 'redis',
    endpoints: { env: 'REDIS_SEEDS', default: 'redis-1:6379,redis-2:6379,redis-3:6379' },
    probe: 'cluster',
    // The services are named: `bench` is in no profile, so an `up` without a service list
    // would start it too.
    help: 'docker compose --profile redis-cluster up -d --wait redis-1 redis-2 redis-3 redis-cluster-init',
  },
  // No scenario uses these three yet. The harness checks the extension only; where the
  // server runs is left to the first scenario that needs one to establish.
  mysql: { extension: 'pdo_mysql' },
  postgres: { extension: 'pdo_pgsql' },
  sqlite: { extension: 'pdo_sqlite' },
  // Nothing to check: scenarios in this repository must not need it.
  network: {},
};

/**
 * The probe runs in the PHP that grades the scenario, so "the extension is loaded" and
 * "the service answers" are measured in the runtime the tests get. It reads the checks as
 * JSON from stdin and prints a JSON array of { service, problem } for the ones that fail.
 */
const PROBE = `
ini_set('display_errors', 'stderr');
$checks = json_decode(stream_get_contents(STDIN), true);
$problems = array();
foreach ($checks as $check) {
    $service = $check['service'];
    if (!empty($check['extension']) && !extension_loaded($check['extension'])) {
        $problems[] = array('service' => $service, 'problem' => 'PHP extension "' . $check['extension'] . '" is not loaded');
    }
    if (empty($check['endpoint'])) {
        continue;
    }
    $parts = explode(':', $check['endpoint'], 2);
    $port = intval($parts[1] ?? 0) ?: 6379;
    $socket = @fsockopen($parts[0], $port, $errno, $errstr, 2);
    if ($socket === false) {
        $problems[] = array('service' => $service, 'problem' => $check['endpoint'] . ' is not reachable (' . ($errstr !== '' ? $errstr : 'error ' . $errno) . ')');
        continue;
    }
    stream_set_timeout($socket, 2);
    if ($check['probe'] === 'ping') {
        fwrite($socket, "PING\\r\\n");
        $reply = str_replace(array("\\r", "\\n"), '', (string) fgets($socket));
        if ($reply !== '+PONG') {
            $problems[] = array('service' => $service, 'problem' => $check['endpoint'] . ' answered "' . $reply . '" to PING, expected +PONG');
        }
    } else {
        fwrite($socket, "CLUSTER INFO\\r\\n");
        $header = (string) fgets($socket);
        $info = '';
        if (isset($header[0]) && $header[0] === '$') {
            $length = intval(substr($header, 1));
            while (strlen($info) < $length && !feof($socket)) {
                $info .= (string) fread($socket, $length - strlen($info));
            }
        }
        if (strpos($info, 'cluster_state:ok') === false) {
            $state = preg_match('/^cluster_state:(\\S+)/m', $info, $m) ? $m[1] : 'unknown';
            $problems[] = array('service' => $service, 'problem' => $check['endpoint'] . ' reports cluster_state ' . $state . ', expected ok');
        }
    }
    fclose($socket);
}
echo json_encode($problems);
`;

/** One check per extension and per endpoint, for the services the scenario requires. */
export function serviceChecks(requires, env = process.env) {
  return requires.flatMap((service) => {
    const spec = SERVICES[service];
    const checks = [];
    if (spec.extension) checks.push({ service, extension: spec.extension });
    if (spec.endpoints) {
      const endpoints = (env[spec.endpoints.env] || spec.endpoints.default).split(',').map((e) => e.trim()).filter(Boolean);
      for (const endpoint of endpoints) checks.push({ service, endpoint, probe: spec.probe });
    }
    return checks;
  });
}

/**
 * Check that every service a scenario requires is usable, before anything is graded.
 * A scenario that requires nothing starts no probe.
 * Returns { ok, checks, problems: string[] } and, when ok is false, `error` with the reason.
 */
export function runPreflight(requires, { env = process.env, php = env.BENCH_PHP || 'php', spawn = spawnSync } = {}) {
  const checks = serviceChecks(requires, env);
  if (checks.length === 0) return { ok: true, checks: [], problems: [] };

  const res = spawn(php, ['-r', PROBE], { input: JSON.stringify(checks), encoding: 'utf8', timeout: 30_000 });
  if (res.error) {
    return { ok: false, checks, problems: [], error: `the service check needs PHP and could not run: ${res.error.message}` };
  }
  let reported;
  try {
    reported = JSON.parse(res.stdout.trim());
  } catch {
    reported = null;
  }
  const wellFormed = Array.isArray(reported) && reported.every((p) => p && typeof p.service === 'string' && typeof p.problem === 'string');
  if (res.status !== 0 || !wellFormed) {
    return { ok: false, checks, problems: [], error: `the service check could not run (exit ${res.status}): ${tail(`${res.stderr}\n${res.stdout}`, 5)}` };
  }
  if (reported.length === 0) return { ok: true, checks, problems: [] };

  const problems = reported.map((p) => `${p.service}: ${p.problem}`);
  const services = [...new Set(reported.map((p) => p.service))];
  const help = [...new Set(services.map((s) => SERVICES[s].help).filter(Boolean))];
  return {
    ok: false,
    checks,
    problems,
    error: `requires "${services.join('", "')}" is not satisfied: ${problems.join('; ')}${help.length ? `. Start it with: ${help.join('; ')}` : ''}`,
  };
}
