#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs as nodeParseArgs } from 'node:util';
import { loadConfig, cfgPath } from '../src/config.mjs';
import { discoverScenarios } from '../src/scenarios.mjs';
import { validateStructural, validateDynamic } from '../src/validate.mjs';
import { materializeWorkspace, gitAvailable } from '../src/materialize.mjs';
import { buildPrompt } from '../src/prompt.mjs';
import { runGrade } from '../src/grade.mjs';
import { runAll } from '../src/run-all.mjs';
import { runDiagnose } from '../src/diagnose.mjs';
import { buildScoreTable } from '../src/report.mjs';
import { lockCell, prepareVendor } from '../src/vendor.mjs';

/** Usage line per command: the single source for help output and usage errors. */
const USAGE = {
  list: 'bench list [--json] [--scenarios-dir <dir>]',
  validate: 'bench validate [--scenario <id>] [--cell <id-or-constraint>] [--json] [--out <file>] [--dynamic] [--keep] [--scenarios-dir <dir>]',
  materialize: 'bench materialize --scenario <id> --out <dir> [--with-hidden] [--cell <id-or-constraint>] [--scenarios-dir <dir>]',
  prompt: 'bench prompt --scenario <id> [--scenarios-dir <dir>]',
  run: 'bench run --scenario <id> (--agent "<cmd with {{workspace}} {{prompt}}>" | --patch <file>) [--cell <id-or-constraint>] [--keep] [--json] [--out <file>] [--scenarios-dir <dir>]',
  'run-all': 'bench run-all --agent "<cmd with {{workspace}} {{prompt}}>" [--cell <id-or-constraint>] [--out <dir>] [--scenario <id>] [--runs N] [--model <id>] [--json] [--keep] [--scenarios-dir <dir>]',
  diagnose: 'bench diagnose --scenario <id> --agent "<cmd with {{workspace}} {{prompt}}>" [--judge "<cmd with {{prompt}}>"] [--cell <id-or-constraint>] [--keep] [--json] [--out <file>] [--scenarios-dir <dir>]',
  report: 'bench report [--dir <dir>] [--out <file>] [--quiet] [--scenarios-dir <dir>]',
  'vendor:lock': 'bench vendor:lock [--cell <id-or-constraint>]',
  'vendor:prepare': 'bench vendor:prepare [--cell <id-or-constraint>]',
};

function usageText() {
  return ['Usage: bench <command> [options]', '', 'Commands:', ...Object.values(USAGE).map((line) => `  ${line}`)].join('\n');
}

function die(msg, code = 2) {
  console.error(`bench: ${msg}`);
  process.exit(code);
}

const OPTIONS = {
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'V' },
  dynamic: { type: 'boolean' },
  json: { type: 'boolean' },
  keep: { type: 'boolean' },
  quiet: { type: 'boolean' },
  'with-hidden': { type: 'boolean' },
  scenario: { type: 'string' },
  cell: { type: 'string' },
  agent: { type: 'string' },
  judge: { type: 'string' },
  patch: { type: 'string' },
  out: { type: 'string' },
  dir: { type: 'string' },
  runs: { type: 'string' },
  model: { type: 'string' },
  'scenarios-dir': { type: 'string' },
};

/**
 * Strict option parsing. An unknown flag, a stray positional or a missing value
 * exits 2 with the usage instead of being ignored.
 */
function parseArgs(argv) {
  try {
    return nodeParseArgs({ args: argv, options: OPTIONS }).values;
  } catch (e) {
    die(`${String(e.message).split('\n')[0]}\n${usageText()}`);
  }
}

function scenariosOrDie(cfg, id = null, dirOverride = null) {
  const all = discoverScenarios(dirOverride ?? cfgPath(cfg, 'scenarios'));
  if (!id) return all;
  const found = all.find((s) => s.id === id);
  if (!found) die(`scenario "${id}" not found (see: bench list)`);
  return [found];
}

/** --cell accepts a cell id ("laravel-13") or a laravel constraint ("^13.0"). */
function cellsOrDie(cfg, idOrConstraint = null) {
  if (!idOrConstraint) return cfg.matrix;
  const cells = cfg.matrix.filter((c) => c.id === idOrConstraint || c.laravel === idOrConstraint);
  if (cells.length === 0) die(`no matrix cell matching "${idOrConstraint}" (see bench.json)`);
  return cells;
}

/**
 * A command that has no pair to grade says so. Its loops skip a scenario that does not declare
 * the cell, so the sweep would otherwise end with nothing graded and exit 0: `[].every(…)` is
 * true. A manifest that cannot be read is left to the command, which reports it.
 */
function dieWhenNothingToGrade(scenarios, cells) {
  const gradeable = scenarios.some((s) => !s.doc || cells.some((c) => s.doc.laravel?.includes(c.laravel)));
  if (gradeable) return;
  const who = scenarios.length === 1
    ? `scenario "${scenarios[0].id}" does not declare`
    : `none of the ${scenarios.length} scenarios selected declares`;
  die(`nothing to grade: ${who} ${cells.map((c) => `cell "${c.id}" (laravel ${c.laravel})`).join(', ')}`);
}

function formatVersions(versions, missing = 'not installed') {
  return Object.entries(versions).map(([name, version]) => `${name} ${version ?? missing}`).join(', ');
}

/**
 * Fail fast on a mistyped placeholder. The agent command is run through a shell after
 * substitution, so a missing placeholder would otherwise leave the agent without its
 * paths and the run would grade as no-change.
 */
function requirePlaceholders(cmdText, placeholders, flag, command) {
  const missing = placeholders.filter((p) => !cmdText.includes(p));
  if (missing.length > 0) die(`${flag} is missing ${missing.join(' and ')}\nusage: ${USAGE[command]}`);
}

function main() {
  const cmd = process.argv[2];
  const args = parseArgs(process.argv.slice(3));
  const cfg = loadConfig();

  if (cmd === '--version' || cmd === '-V' || args.version) {
    console.log(JSON.parse(readFileSync(path.join(cfg._root, 'package.json'), 'utf8')).version);
    return;
  }

  if (cmd === '--help' || cmd === '-h' || cmd === 'help') {
    console.log(usageText());
    return;
  }

  if (args.help) {
    console.log(USAGE[cmd] ? `usage: ${USAGE[cmd]}` : usageText());
    return;
  }

  if (!gitAvailable()) die('git is required for workspace materialization and patching');

  const workspacesRoot = path.join(cfg._root, cfg.paths.var, 'workspaces');

  try {
    if (cmd === 'list') {
      const scenarios = discoverScenarios(args['scenarios-dir'] ?? cfgPath(cfg, 'scenarios'));
      if (args.json) {
        console.log(JSON.stringify(scenarios.map(({ id, dir, doc }) => ({ id, dir, status: doc?.status ?? 'invalid' })), null, 2));
      } else {
        console.log(`matrix: ${cfg.matrix.map((c) => `${c.id} (laravel ${c.laravel}, php ${c.php})`).join(' | ')}`);
        console.log('');
        for (const s of scenarios) {
          const status = s.doc?.status ?? 'INVALID';
          console.log(`${s.id.padEnd(45)} ${String(s.doc?.difficulty ?? '?').padEnd(4)} ${status.padEnd(10)} [${s.familyDir}]`);
        }
      }
      process.exitCode = 0;
      return;
    }

    if (cmd === 'validate') {
      const scenarios = scenariosOrDie(cfg, args.scenario, args['scenarios-dir']);
      const cells = cellsOrDie(cfg, args.cell);
      if (args.dynamic) dieWhenNothingToGrade(scenarios, cells);
      let anyFail = false;
      const report = [];

      for (const s of scenarios) {
        if (!args.dynamic) {
          const structural = validateStructural(cfg, s);
          report.push({ scenario: s.id, structural: structural.ok, errors: structural.errors, warnings: structural.warnings });
          if (!structural.ok) anyFail = true;
          if (!args.json) {
            console.log(`${structural.ok ? 'PASS' : 'FAIL'}  ${s.id} (structural)`);
            for (const e of structural.errors) console.log(`      error:   ${e}`);
            for (const w of structural.warnings) console.log(`      warning: ${w}`);
          }
          continue;
        }

        for (const cell of cells) {
          if (!s.doc?.laravel?.includes(cell.laravel)) continue;
          const dyn = validateDynamic(cfg, s, cell, { workspacesRoot, keep: args.keep });
          report.push(dyn);
          if (!dyn.ok) anyFail = true;
          if (!args.json) {
            console.log(`${dyn.ok ? 'PASS' : 'FAIL'}  ${s.id} @ ${cell.id} (dynamic gate: ${dyn.steps.filter((x) => x.pass).length}/${dyn.steps.length} steps green)`);
            for (const st of dyn.steps) {
              console.log(`      ${st.pass ? 'ok  ' : 'FAIL'}  ${st.name.padEnd(40)} ${st.pass ? '' : `exit=${st.code} ${st.output?.split('\n')[0] ?? ''}`}`);
            }
            if (dyn.fatal) console.log(`      fatal: ${dyn.fatal}`);
          }
        }
      }

      if (args.json) console.log(JSON.stringify(report, null, 2));
      if (args.out) {
        writeFileSync(path.resolve(args.out), JSON.stringify(report, null, 2));
      }
      process.exitCode = anyFail ? 1 : 0;
      return;
    }

    if (cmd === 'materialize') {
      if (!args.scenario || !args.out) die(`usage: ${USAGE.materialize}`);
      const [s] = scenariosOrDie(cfg, args.scenario, args['scenarios-dir']);
      const [cell] = cellsOrDie(cfg, args.cell);
      const vendorDir = path.join(cfg._root, cfg.paths.var, 'vendor', cell.id);
      const out = path.resolve(args.out);
      materializeWorkspace({
        baseDir: path.join(cfg._root, cfg.paths.base),
        scenarioDir: s.dir,
        cell,
        outDir: out,
        withHidden: !!args['with-hidden'],
        vendorDir: existsSync(path.join(vendorDir, 'autoload.php')) ? vendorDir : null,
        protectedPaths: cfg.grader?.protectedPaths,
      });
      writeFileSync(path.join(out, 'PROMPT.md'), buildPrompt(s.doc));
      console.log(`materialized ${s.id} @ ${cell.id} -> ${out}`);
      process.exitCode = 0;
      return;
    }

    if (cmd === 'prompt') {
      if (!args.scenario) die(`usage: ${USAGE.prompt}`);
      const [s] = scenariosOrDie(cfg, args.scenario, args['scenarios-dir']);
      process.stdout.write(buildPrompt(s.doc));
      process.exitCode = 0;
      return;
    }

    if (cmd === 'run') {
      if (!args.scenario || (!args.agent && !args.patch)) {
        die(`usage: ${USAGE.run}`);
      }
      if (args.agent) requirePlaceholders(args.agent, ['{{workspace}}', '{{prompt}}'], '--agent', 'run');
      const scenarios = scenariosOrDie(cfg, args.scenario, args['scenarios-dir']);
      const cells = cellsOrDie(cfg, args.cell);
      dieWhenNothingToGrade(scenarios, cells);
      const results = [];
      let exitCode = 0;
      for (const s of scenarios) {
        for (const cell of cells) {
          if (s.doc && !s.doc.laravel.includes(cell.laravel)) continue;
          const r = runGrade({
            cfg,
            scenario: s,
            cell,
            workspacesRoot,
            agentCmd: args.agent ?? null,
            patchFile: args.patch ?? null,
            keep: args.keep,
          });
          results.push(r);
          console.log(`${r.verdict.toUpperCase().padEnd(18)} ${r.scenario} @ ${r.cell}`);
          if (r.verdict === 'fail-visible' || r.verdict === 'fail-hidden') {
            const out = (r.visible?.code !== 0 ? r.visible?.output : r.hidden?.output) ?? '';
            for (const line of out.split('\n').filter(Boolean).slice(-15)) console.log(`      ${line}`);
          }
          if (r.verdict === 'error') console.log(`      error: ${r.error ?? 'no reason recorded'}`);
          if (r.verdict !== 'pass') exitCode = 1;
        }
      }
      if (args.json) console.log(JSON.stringify(results, null, 2));
      if (args.out) {
        writeFileSync(path.resolve(args.out), JSON.stringify(results, null, 2));
      }
      process.exitCode = exitCode;
      return;
    }

    if (cmd === 'run-all') {
      if (!args.agent) {
        die(`usage: ${USAGE['run-all']}`);
      }
      requirePlaceholders(args.agent, ['{{workspace}}', '{{prompt}}'], '--agent', 'run-all');
      const scenariosDir = args['scenarios-dir'] ? path.resolve(args['scenarios-dir']) : cfgPath(cfg, 'scenarios');
      // runAll takes `only` as a filter, so an id that names nothing is refused here, as the other commands refuse it
      const selected = scenariosOrDie(cfg, args.scenario ?? null, scenariosDir);
      if (selected.length === 0) die(`no scenario found under "${scenariosDir}"; nothing to grade`);
      const cells = cellsOrDie(cfg, args.cell);
      dieWhenNothingToGrade(selected, cells);
      const outDir = args.out ? path.resolve(args.out) : path.join(cfg._root, cfg.paths.var, 'agent-runs');
      const results = [];
      for (const cell of cells) {
        const { results: cellResults, passed, errored } = runAll({
          cfg,
          scenariosDir,
          agentCmd: args.agent,
          cell,
          workspacesRoot,
          outDir,
          keep: args.keep,
          only: args.scenario ?? null,
          runs: Math.max(1, parseInt(args.runs ?? '1', 10) || 1),
          model: args.model ?? null,
        });
        console.log(`\ncell ${cell.id}: ${passed}/${cellResults.length} scenarios passed${errored ? `, ${errored} errored and not graded` : ''}`);
        results.push(...cellResults);
      }
      if (args.json) console.log(JSON.stringify(results, null, 2));
      process.exitCode = results.every((r) => r.verdict === 'pass') ? 0 : 1;
      return;
    }

    if (cmd === 'diagnose') {
      if (!args.scenario || !args.agent) {
        die(`usage: ${USAGE.diagnose}`);
      }
      requirePlaceholders(args.agent, ['{{workspace}}', '{{prompt}}'], '--agent', 'diagnose');
      if (args.judge) requirePlaceholders(args.judge, ['{{prompt}}'], '--judge', 'diagnose');
      const scenarios = scenariosOrDie(cfg, args.scenario, args['scenarios-dir']);
      const cells = cellsOrDie(cfg, args.cell);
      dieWhenNothingToGrade(scenarios, cells);
      const results = [];
      for (const s of scenarios) {
        for (const cell of cells) {
          if (s.doc && !s.doc.laravel.includes(cell.laravel)) continue;
          const r = runDiagnose({ cfg, scenario: s, cell, workspacesRoot, agentCmd: args.agent, judgeCmd: args.judge ?? null, keep: args.keep });
          results.push(r);
          console.log(`${r.verdict.toUpperCase().padEnd(16)} ${r.scenario} @ ${r.cell}  matched: [${r.matched.join(', ')}]`);
        }
      }
      if (args.json) console.log(JSON.stringify(results, null, 2));
      if (args.out) {
        writeFileSync(path.resolve(args.out), JSON.stringify(results, null, 2));
      }
      process.exitCode = results.every((r) => r.verdict === 'diagnosis-pass') ? 0 : 1;
      return;
    }

    if (cmd === 'report') {
      const dir = args.dir ? path.resolve(args.dir) : path.join(cfg._root, cfg.paths.var, 'gate-reports');
      const { agents, markdown } = buildScoreTable(dir, args['scenarios-dir'] ?? cfgPath(cfg, 'scenarios'));
      if (args.out) {
        writeFileSync(path.resolve(args.out), markdown + '\n');
      }
      if (!args.quiet) {
        console.log(markdown);
        for (const label of Object.keys(agents)) {
          console.error('agent "' + label + '": ' + Object.keys(agents[label]).length + ' scenarios with recorded verdicts');
        }
      }
      process.exitCode = 0;
      return;
    }

    if (cmd === 'vendor:lock' || cmd === 'vendor:prepare') {
      const prepare = cmd === 'vendor:prepare';
      for (const cell of cellsOrDie(cfg, args.cell)) {
        try {
          if (prepare) {
            const { vendorDir, versions } = prepareVendor({ cfg, cell });
            console.log(`vendor cache ready: ${vendorDir} (${formatVersions(versions)})`);
          } else {
            console.log(`locked ${cell.id}: ${formatVersions(lockCell({ cfg, cell }), 'not locked')}`);
          }
        } catch (e) {
          console.error(`bench: ${e.message}`);
          process.exitCode = 1;
          return;
        }
      }
      process.exitCode = 0;
      return;
    }

    die(cmd ? `unknown command "${cmd}"\n${usageText()}` : `missing command\n${usageText()}`);
  } catch (e) {
    die(String(e?.stack ?? e), 1);
  }
}

main();
