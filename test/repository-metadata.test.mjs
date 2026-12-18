import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../src/config.mjs';

const root = loadConfig()._root;
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');
const REPOSITORY = 'kefyusuf/laravel-agent-bench';

test('package.json names the license the repository is published under, and where the repository is', () => {
  const pkg = JSON.parse(read('package.json'));

  assert.match(read('LICENSE'), /^MIT License\b/);
  assert.equal(pkg.license, 'MIT');
  assert.deepEqual(pkg.repository, { type: 'git', url: `git+https://github.com/${REPOSITORY}.git` });
  assert.deepEqual(pkg.bugs, { url: `https://github.com/${REPOSITORY}/issues` });
  assert.equal(pkg.homepage, `https://github.com/${REPOSITORY}#readme`);
});

/** The directives of an .editorconfig file, by section header. */
function sections(ini) {
  const out = {};
  let current = null;
  for (const raw of ini.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('[')) {
      current = line;
      out[current] = [];
    } else if (line && !line.startsWith('#') && current) {
      out[current].push(line);
    }
  }
  return Object.fromEntries(Object.entries(out).map(([header, lines]) => [header, lines.join('\n')]));
}

test('.editorconfig states the line endings and the indentation the repository uses', () => {
  const ini = sections(read('.editorconfig'));

  assert.match(ini['[*]'], /end_of_line = lf/);
  assert.match(ini['[*]'], /indent_style = space/);
  assert.match(ini['[*]'], /charset = utf-8/);
  assert.match(ini['[*]'], /insert_final_newline = true/);
  // the harness and the configuration files
  assert.match(ini['[*.{js,mjs,cjs,json,yml,yaml}]'], /indent_size = 2/);
  // PHP, phpunit.xml and the composer.json template that mirrors Laravel's
  assert.match(ini['[*.{php,xml,in}]'], /indent_size = 4/);
  // a context line of a patch is a single space, and Markdown uses two for a line break
  assert.match(ini['[*.{patch,md}]'], /trim_trailing_whitespace = false/);
});
