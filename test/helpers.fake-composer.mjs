import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * A stand-in for composer, for tests of the lock file commands. It records each call as a
 * JSON line in $FAKE_COMPOSER_LOG: the directory it ran in, its arguments, and the
 * composer.lock it found there. `validate` exits 2 when there is no lock, or when
 * $FAKE_COMPOSER_VALIDATE is "out-of-date". `update` writes a lock. `install` refuses to
 * run without a lock and writes a vendor tree whose installed.json names two packages.
 */
const FAKE_COMPOSER = [
  "const fs = require('fs');",
  'const args = process.argv.slice(2);',
  "const lock = fs.existsSync('composer.lock') ? fs.readFileSync('composer.lock', 'utf8') : null;",
  "fs.appendFileSync(process.env.FAKE_COMPOSER_LOG, JSON.stringify({ cwd: process.cwd(), args, lock }) + '\\n');",
  "if (args[0] === 'validate') process.exit(lock && process.env.FAKE_COMPOSER_VALIDATE !== 'out-of-date' ? 0 : 2);",
  "if (args[0] === 'update') fs.writeFileSync('composer.lock', JSON.stringify({ locked: 'by update' }));",
  "if (args[0] === 'install') {",
  "  if (!lock) process.exit(1);",
  "  fs.mkdirSync('vendor/composer', { recursive: true });",
  "  fs.writeFileSync('vendor/composer/installed.json', JSON.stringify({ packages: [",
  "    { name: 'laravel/framework', version: 'v13.0.0' },",
  "    { name: 'phpunit/phpunit', version: '11.5.58' },",
  '  ] }));',
  '}',
  '',
].join('\n');

/** Write the stand-in into dir; the return value is what BENCH_COMPOSER should be set to. */
export function writeFakeComposer(dir) {
  const script = path.join(dir, 'fake-composer.cjs');
  writeFileSync(script, FAKE_COMPOSER);
  return `node "${script}"`;
}

/** The calls the stand-in recorded, in order; none were made when the log does not exist. */
export function composerCalls(logPath) {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}
