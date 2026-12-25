import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../src/config.mjs';

const root = loadConfig()._root;

/** A file of the repository, as text. */
export const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

/** Every workflow file under .github/workflows, by file name. */
export const workflowFiles = () => readdirSync(path.join(root, '.github/workflows')).filter((f) => /\.ya?ml$/.test(f));

/**
 * Each job of a workflow as [name, text]: from its two-space key under `jobs:` to the next
 * one. The workflows are read as text, not parsed: the repository has no YAML dependency,
 * and a guard only has to recognise the lines it is about.
 */
export function jobBlocks(workflow) {
  const jobsAt = workflow.indexOf('\njobs:');
  assert.ok(jobsAt >= 0, 'the workflow has no jobs section');
  const jobs = workflow.slice(jobsAt);
  const starts = [...jobs.matchAll(/^ {2}([A-Za-z0-9_-]+):\s*$/gm)];
  return starts.map((m, i) => [m[1], jobs.slice(m.index, starts[i + 1]?.index)]);
}
