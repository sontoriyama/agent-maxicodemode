#!/usr/bin/env node
// Distribution probe: ask each locally installed agent, headlessly, to use the codemode MCP server
// and say whether it worked. Never interactive, never writes to an agent's config: the MCP entry is
// only reported through a --setup dry run, so a probe can never break a working setup.
//
//   node scripts/harness-probe.mjs --list
//   node scripts/harness-probe.mjs --print-cmd pi
//   node scripts/harness-probe.mjs --run pi --bank C:/provesharneses
//   node scripts/harness-probe.mjs --run all --timeout 240
//   node scripts/harness-probe.mjs --install-skill --bank C:/provesharneses
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installSkill } from '../src/doctor.mjs';
import { commandResolves, setupMcpEntries } from '../src/setup.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
// Portable default: an absolute drive path would be created literally (`./C:/...`) on POSIX.
const DEFAULT_BANK = process.env.CODEMODE_HARNESS_BANK || join(homedir(), 'provesharneses');

export function parseArgs(argv) {
  const opts = { mode: 'list', ids: [], bank: DEFAULT_BANK, timeoutMs: 240_000, manifest: null, promptFile: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--list') opts.mode = 'list';
    else if (arg === '--print-cmd') { opts.mode = 'print'; opts.ids.push(...(argv[++i] ?? 'all').split(',')); }
    else if (arg === '--run') { opts.mode = 'run'; opts.ids.push(...(argv[++i] ?? 'all').split(',')); }
    else if (arg === '--install-skill') opts.mode = 'install-skill';
    else if (arg === '--bank') opts.bank = argv[++i];
    else if (arg.startsWith('--bank=')) opts.bank = arg.slice('--bank='.length);
    else if (arg === '--timeout') {
      const seconds = Number(argv[++i]);
      // NaN silently disables spawnSync's timeout, which turns a typo into a hung probe.
      if (!Number.isFinite(seconds) || seconds <= 0) {
        throw new Error(`--timeout requires a positive number of seconds (got ${argv[i] ?? 'nothing'})`);
      }
      opts.timeoutMs = seconds * 1000;
    }
    else if (arg === '--manifest') opts.manifest = argv[++i];
    else if (arg === '--prompt-file') opts.promptFile = argv[++i];
    else if (arg === '--help' || arg === '-h') opts.mode = 'help';
    else throw new Error(`unknown argument: ${arg}`);
  }
  return opts;
}

function loadManifest(manifestPath) {
  const file = manifestPath ? resolve(manifestPath) : join(REPO, 'bench', 'harnesses.json');
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  return { file, ...manifest };
}

function select(manifest, ids) {
  const all = manifest.harnesses;
  if (ids.length === 0 || ids.includes('all')) return all;
  const unknown = ids.filter((id) => !all.some((h) => h.id === id));
  if (unknown.length > 0) {
    throw new Error(`unknown harness: ${unknown.join(', ')} (known: ${all.map((h) => h.id).join(', ')})`);
  }
  return all.filter((h) => ids.includes(h.id));
}

function loadPrompt(manifest, promptFile) {
  const file = promptFile ? resolve(promptFile) : join(dirname(manifest.file), manifest.promptFile);
  return { file, text: readFileSync(file, 'utf8').trim() };
}

// cmd.exe has no reliable way to pass a multi-line quoted argument, so on Windows the prompt is
// flattened to one line and recorded as such; POSIX hosts get it verbatim.
function probeArgv(harness, prompt, { flatten }) {
  const text = flatten ? prompt.replace(/\s+/g, ' ').trim() : prompt;
  return harness.headless.map((part) => part.replace('{prompt}', text));
}

// cmd.exe treats | < > & as operators, so every argument is quoted and an embedded double quote
// becomes an apostrophe: the probe prompt has no code in it, only prose.
export function quoteForCmd(text) {
  // `%%` is how cmd.exe passes a literal `%` through an argument: unescaped, `%VAR%` would expand.
  return `"${String(text).replace(/"/g, "'").replace(/%/g, '%%')}"`;
}

function invocation(harness, args) {
  if (process.platform !== 'win32') return { file: harness.bin, args, shell: false };
  const line = [harness.bin, ...args]
    .map((arg) => (/[\s"&|<>^]/.test(arg) || arg === '' ? quoteForCmd(arg) : arg))
    .join(' ');
  return { file: line, args: [], shell: true };
}

function runProcess(harness, args, { timeout }) {
  const inv = invocation(harness, args);
  return spawnSync(inv.file, inv.args, {
    encoding: 'utf8',
    timeout,
    maxBuffer: 8 * 1024 * 1024,
    shell: inv.shell,
    env: process.env,
  });
}

function version(harness) {
  const out = runProcess(harness, harness.versionArgs, { timeout: 20_000 });
  if (out.error) return { ok: false, message: out.error.message };
  return { ok: out.status === 0, version: String(out.stdout || out.stderr || '').trim().split('\n')[0] };
}

function mcpEntryStatus(harness) {
  const report = setupMcpEntries({ agents: [harness.mcpTarget], dryRun: true });
  const first = report.results[0] ?? {};
  return { target: harness.mcpTarget, status: first.status ?? 'unknown', written: false };
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function writeRecord(bank, runId, harness, record) {
  const dir = join(bank, 'runs', runId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${harness.id}.json`), `${JSON.stringify(record, null, 2)}\n`);
  return join(dir, `${harness.id}.json`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.mode === 'help') {
    console.log('usage: harness-probe.mjs [--list] [--print-cmd <ids|all>] [--run <ids|all>] [--install-skill] [--bank <dir>] [--timeout <s>] [--manifest <file>] [--prompt-file <file>]');
    return 0;
  }
  const manifest = loadManifest(opts.manifest);

  if (opts.mode === 'install-skill') {
    const results = select(manifest, opts.ids).filter((h) => h.skillTarget).map((h) => ({
      harness: h.id,
      ...installSkill({ target: h.skillTarget }),
    }));
    console.log(JSON.stringify({ bank: opts.bank, results }, null, 2));
    return results.every((r) => r.ok) ? 0 : 1;
  }

  const prompt = loadPrompt(manifest, opts.promptFile);
  const flatten = process.platform === 'win32';
  const harnesses = select(manifest, opts.ids);

  if (opts.mode === 'list') {
    console.log(JSON.stringify({
      manifest: manifest.file,
      prompt: prompt.file,
      bank: opts.bank,
      harnesses: harnesses.map((h) => ({
        id: h.id,
        label: h.label,
        installed: commandResolves(h.bin),
        version: commandResolves(h.bin) ? version(h) : null,
        mcpEntry: mcpEntryStatus(h),
        skillTarget: h.skillTarget ?? null,
      })),
    }, null, 2));
    return 0;
  }

  if (opts.mode === 'print') {
    console.log(JSON.stringify(harnesses.map((h) => ({
      id: h.id,
      argv: [h.bin, ...probeArgv(h, prompt.text, { flatten })],
      promptMode: flatten ? 'single-line' : 'verbatim',
    })), null, 2));
    return 0;
  }

  const runId = stamp();
  const summary = [];
  for (const harness of harnesses) {
    const installed = commandResolves(harness.bin);
    const entry = mcpEntryStatus(harness);
    const base = { harness: harness.id, label: harness.label, installed, mcpEntry: entry, runId };
    if (!installed) {
      const record = { ...base, skipped: true, reason: `"${harness.bin}" is not on PATH` };
      summary.push(record);
      writeRecord(opts.bank, runId, harness, record);
      continue;
    }
    const argv = probeArgv(harness, prompt.text, { flatten });
    const startedAt = new Date().toISOString();
    const startedMs = Date.now();
    const out = runProcess(harness, argv, { timeout: opts.timeoutMs });
    const record = {
      ...base,
      version: version(harness),
      argv,
      commandLine: invocation(harness, argv).args.length === 0 ? invocation(harness, argv).file : null,
      promptMode: flatten ? 'single-line' : 'verbatim',
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - startedMs,
      exitCode: out.status,
      timedOut: out.error?.code === 'ETIMEDOUT',
      stdout: String(out.stdout ?? ''),
      stderr: String(out.stderr ?? ''),
      // Recording only code-less errors hid ENOBUFS, EACCES and ENOENT behind exitCode: null.
      ...(out.error ? { error: { message: out.error.message, code: out.error.code ?? null } } : {}),
    };
    writeRecord(opts.bank, runId, harness, record);
    summary.push({ ...record, stdout: undefined, stderr: undefined, ok: out.status === 0 });
  }

  const dir = join(opts.bank, 'runs', runId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify({ runId, dir, summary }, null, 2));
  return summary.every((s) => s.skipped || s.ok) ? 0 : 1;
}

// Run only as a command: importing it (its own test does) must not execute a probe.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (e) {
    console.error(`[harness-probe] ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 2;
  }
}
