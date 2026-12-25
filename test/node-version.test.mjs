import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../src/config.mjs';

const root = loadConfig()._root;
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

/** Major version of the floor declared in package.json "engines.node" (">=22" → 22). */
function enginesFloor() {
  const floor = JSON.parse(read('package.json')).engines.node.match(/>=\s*(\d+)/);
  assert.ok(floor, 'engines.node must declare a ">=N" floor');
  return Number(floor[1]);
}

/** Major versions the workflow asks setup-node for, as literals or matrix entries. */
function workflowMajors() {
  return [...read('.github/workflows/benchmark.yml').matchAll(/^\s*(?:-\s*)?node(?:-version)?:\s*(.+)$/gm)]
    .flatMap((m) => [...m[1].matchAll(/\d+/g)].map((n) => Number(n[0])));
}

/** The lowest version a range like "^20.19.0 || ^22.13.0 || >=24" accepts at or above a major version. */
function lowestVersion(range, floorMajor) {
  const accepted = range.split('||').map((part) => part.trim().replace(/^\D+/, '').split('.').map(Number)).filter((v) => v[0] >= floorMajor);
  accepted.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  assert.ok(accepted.length > 0, `node ${range} accepts no version at or above ${floorMajor}`);
  return accepted[0];
}

test('the Node version the README asks for is one the lint toolchain accepts', () => {
  const eslint = JSON.parse(read('node_modules/eslint/package.json'));
  // the lowest version that is both at the project's own floor and inside the toolchain's range
  const lowest = lowestVersion(eslint.engines.node, enginesFloor());

  const requirement = read('README.md').split('## Requirements')[1]?.split('\n## ')[0];
  assert.ok(requirement, 'README must have a "## Requirements" section');
  assert.ok(
    requirement.includes(`≥ ${lowest[0]}.${lowest[1]}`),
    `README must name the lint toolchain's floor: ${eslint.name} ${eslint.version} declares node ${eslint.engines.node}`,
  );
});

test('every declared Node version is at least the engines floor', () => {
  const floor = enginesFloor();

  assert.ok(existsSync(path.join(root, '.nvmrc')), '.nvmrc must declare the version contributors run');
  const nvmrc = read('.nvmrc').match(/\d+/);

  const declared = {
    '.nvmrc': nvmrc ? [Number(nvmrc[0])] : [],
    'docker/Dockerfile': [...read('docker/Dockerfile').matchAll(/(?:FROM|COPY --from=)node:(\d+)-/g)].map((m) => Number(m[1])),
    '.github/workflows/benchmark.yml': workflowMajors(),
  };

  for (const [file, majors] of Object.entries(declared)) {
    assert.ok(majors.length > 0, `${file} must declare a Node version`);
    for (const major of majors) {
      assert.ok(major >= floor, `${file} declares Node ${major}, below the engines floor ${floor}`);
    }
  }
});
