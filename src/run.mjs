#!/usr/bin/env node
// Local code-mode runner: one fresh Node process per program or inline snippet.
// Supports file mode (<program.mjs>), inline mode (--code / -e), and stdin (- / --stdin).
// Only the program's returned value and console.log output are captured into the envelope.
// Full output is spilled to CODEMODE_OUT_DIR (default: .agent/out/).
// NOTE: This is a workflow/output-bounding runner, NOT a security sandbox.
import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inspect } from 'node:util';
import { createMcpBridge, loadMcpConfig, parseMcpInlineSpec } from './mcp-client.mjs';
import { createRegistry, execJson, execTool, mapBounded, ToolCallError } from './tools.mjs';

export const DEFAULT_MAX_CHARS = 32000;
export const DEFAULT_MAX_STDIN_BYTES = 1024 * 1024;

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const MODULE_SYNTAX_RE = /cannot use import statement outside a module|unexpected token 'export'|cannot use 'import\.meta' outside a module/i;

export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

export function parseMaxStdinBytes(raw = process.env.CODEMODE_MAX_STDIN_BYTES) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return DEFAULT_MAX_STDIN_BYTES;
  }
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : DEFAULT_MAX_STDIN_BYTES;
}

export function parseMaxChars(raw = process.env.CODEMODE_MAX_OUTPUT_CHARS) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return DEFAULT_MAX_CHARS;
  }
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : DEFAULT_MAX_CHARS;
}

export function safeJsonStringify(value, space = 0) {
  const ancestors = [];
  return JSON.stringify(
    value,
    function (_key, v) {
      if (typeof v === 'bigint') return `${v.toString()}n`;
      if (typeof v !== 'object' || v === null) return v;
      while (ancestors.length > 0 && ancestors.at(-1) !== this) ancestors.pop();
      if (ancestors.includes(v)) return '[Circular]';
      ancestors.push(v);
      return v;
    },
    space,
  );
}

export function boundOutput(text, maxChars = parseMaxChars()) {
  const limit = parseMaxChars(maxChars);
  if (text.length <= limit) return { text, truncated: false };
  const marker = '\n… code mode output truncated …\n';
  if (limit <= marker.length) {
    return { text: text.slice(0, limit), truncated: true };
  }
  const head = Math.ceil((limit - marker.length) / 2);
  const tail = limit - marker.length - head;
  return {
    text: text.slice(0, head) + marker + (tail > 0 ? text.slice(-tail) : ''),
    truncated: true,
  };
}

export function parseCliArgs(argv, env = process.env) {
  const opts = {
    mode: null, // 'file' | 'code' | 'stdin' | 'list-tools'
    programPath: null,
    code: null,
    argsJson: undefined,
    manifestPath: env.CODEMODE_MANIFEST || null,
    mcpConfigPath: env.CODEMODE_MCP_CONFIG || null,
    mcpSpecs: [],
    plugins: env.CODEMODE_PLUGINS
      ? env.CODEMODE_PLUGINS.split(',').map((s) => s.trim()).filter(Boolean)
      : ['gh', 'engram'],
    listFilter: null,
  };

  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--code' || arg === '-e') {
      if (i + 1 >= argv.length) throw new Error(`${arg} requires a code string`);
      opts.mode = 'code';
      opts.code = argv[++i];
    } else if (arg.startsWith('--code=')) {
      opts.mode = 'code';
      opts.code = arg.slice('--code='.length);
    } else if (arg === '--stdin' || (arg === '-' && opts.mode === null && positional.length === 0)) {
      opts.mode = 'stdin';
    } else if (arg === '--manifest') {
      if (i + 1 >= argv.length) throw new Error('--manifest requires a file path');
      opts.manifestPath = argv[++i];
    } else if (arg.startsWith('--manifest=')) {
      opts.manifestPath = arg.slice('--manifest='.length);
    } else if (arg === '--mcp-config') {
      if (i + 1 >= argv.length) throw new Error('--mcp-config requires a file path');
      opts.mcpConfigPath = argv[++i];
    } else if (arg.startsWith('--mcp-config=')) {
      opts.mcpConfigPath = arg.slice('--mcp-config='.length);
    } else if (arg === '--mcp') {
      if (i + 1 >= argv.length) throw new Error('--mcp requires "alias=command [args...]"');
      opts.mcpSpecs.push(argv[++i]);
    } else if (arg.startsWith('--mcp=')) {
      opts.mcpSpecs.push(arg.slice('--mcp='.length));
    } else if (arg === '--plugins') {
      if (i + 1 >= argv.length) throw new Error('--plugins requires a comma-separated list');
      opts.plugins = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    } else if (arg.startsWith('--plugins=')) {
      opts.plugins = arg.slice('--plugins='.length).split(',').map((s) => s.trim()).filter(Boolean);
    } else if (arg === '--no-default-plugins') {
      opts.plugins = [];
    } else if (arg === '--list-tools') {
      opts.mode = 'list-tools';
      if (i + 1 < argv.length && !argv[i + 1].startsWith('-')) {
        opts.listFilter = argv[++i];
      }
    } else if (arg.startsWith('--list-tools=')) {
      opts.mode = 'list-tools';
      opts.listFilter = arg.slice('--list-tools='.length) || null;
    } else if (arg === '--version' || arg === '-v') {
      opts.mode = 'version';
    } else if (arg === '--help' || arg === '-h') {
      opts.mode = 'help';
    } else if (arg.startsWith('--')) {
      throw new Error(`unknown flag: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  if (opts.mode === 'version' || opts.mode === 'help') {
    return opts;
  }

  if (opts.mode === 'list-tools') {
    if (!opts.listFilter && positional.length > 0) opts.listFilter = positional[0];
    return opts;
  }

  if (opts.mode === 'code' || opts.mode === 'stdin') {
    if (positional.length > 0) opts.argsJson = positional[0];
    return opts;
  }

  if (positional.length > 0) {
    opts.mode = 'file';
    opts.programPath = positional[0];
    opts.argsJson = positional[1];
  }

  return opts;
}

async function readStdin(maxBytes = parseMaxStdinBytes()) {
  const chunks = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    total += buf.length;
    if (total > maxBytes) {
      throw new Error(`stdin exceeds limit of ${maxBytes} bytes`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function formatLogPart(part) {
  if (typeof part === 'string') return part;
  try {
    return safeJsonStringify(part) ?? String(part);
  } catch {
    return inspect(part, { depth: 4, breakLength: Infinity });
  }
}

function normalizeError(err) {
  if (err instanceof ToolCallError) {
    return { kind: 'tool-call', toolName: err.toolName, message: err.message };
  }
  if (err instanceof Error) {
    return { kind: 'exception', message: err.message };
  }
  return { kind: 'exception', message: formatLogPart(err) };
}

export function createSpillHelper(outDir = resolve(process.env.CODEMODE_OUT_DIR ?? '.agent/out')) {
  const baseDir = resolve(outDir);
  return Object.freeze({
    dir: baseDir,
    read(nameOrPath) {
      let target;
      if (!nameOrPath) {
        let entries;
        try {
          entries = readdirSync(baseDir);
        } catch (err) {
          if (err?.code === 'ENOENT') {
            throw new Error('no spill files found in output directory');
          }
          throw err;
        }
        const files = entries
          .filter((f) => f.endsWith('.json'))
          .map((f) => ({ path: resolve(baseDir, f), mtime: statSync(resolve(baseDir, f)).mtimeMs }))
          .sort((a, b) => b.mtime - a.mtime);
        if (files.length === 0) throw new Error('no spill files found in output directory');
        for (const file of files) {
          const parsed = JSON.parse(readFileSync(file.path, 'utf8'));
          if (parsed && parsed.ok !== false) return parsed;
        }
        target = files[0].path;
      } else {
        target = resolve(baseDir, String(nameOrPath));
        const rel = relative(baseDir, target);
        if (rel === '' || rel === '.' || rel.startsWith('..') || isAbsolute(rel)) {
          throw new Error('spill.read path must stay inside CODEMODE_OUT_DIR');
        }
      }
      return JSON.parse(readFileSync(target, 'utf8'));
    },
  });
}

async function importModuleSource(code, { tools, args, spill }) {
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`;
  const mod = await import(dataUrl);
  const run = mod.run ?? mod.default;
  if (typeof run !== 'function') {
    throw new Error('program must export run({ tools, args }) or a default function');
  }
  return run({ tools, args, mapBounded, spill });
}

async function executeSourceCode(code, { tools, args, spill }) {
  let fn;
  try {
    fn = new AsyncFunction('tools', 'args', 'mapBounded', 'execTool', 'execJson', 'spill', code);
  } catch (err) {
    if (!(err instanceof SyntaxError) || !MODULE_SYNTAX_RE.test(err.message)) throw err;
    return importModuleSource(code, { tools, args, spill });
  }
  return fn(tools, args, mapBounded, execTool, execJson, spill);
}

function isDirectCliRun() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
  }
}

function usageText() {
  return [
    'usage:',
    '  agent-maxicodemode <program.mjs> [jsonArgs] [--manifest <file>] [--mcp-config <file>] [--mcp "alias=cmd args"] [--plugins <csv>|--no-default-plugins]',
    '  agent-maxicodemode --code|-e <jsBody> [jsonArgs] [--manifest <file>] [--mcp-config <file>] [--mcp "alias=cmd args"]',
    '  agent-maxicodemode -|--stdin [jsonArgs] [--manifest <file>] [--mcp-config <file>] [--mcp "alias=cmd args"]',
    '  agent-maxicodemode --list-tools [filter] [--manifest <file>] [--mcp-config <file>] [--mcp "alias=cmd args"]',
    '  agent-maxicodemode --version|-v',
    '  agent-maxicodemode --help|-h',
  ].join('\n');
}

function printUsage() {
  console.error(usageText());
}

async function main() {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`[codemode] ${e instanceof Error ? e.message : String(e)}`);
    printUsage();
    process.exit(2);
  }

  if (opts.mode === 'version') {
    console.log(VERSION);
    return;
  }

  if (opts.mode === 'help') {
    console.log(usageText());
    return;
  }

  if (!opts.mode) {
    printUsage();
    process.exit(2);
  }

  let mcpBridge = null;
  let registry;
  try {
    const mcpServers = Object.create(null);
    if (opts.mcpConfigPath) {
      Object.assign(mcpServers, loadMcpConfig(opts.mcpConfigPath));
    }
    for (const spec of opts.mcpSpecs) {
      const { alias, config } = parseMcpInlineSpec(spec);
      mcpServers[alias] = config;
    }
    if (Object.keys(mcpServers).length > 0) {
      mcpBridge = createMcpBridge(mcpServers);
    }
    registry = createRegistry({
      plugins: opts.plugins,
      manifestPath: opts.manifestPath || undefined,
      mcpBridge: mcpBridge || undefined,
    });
  } catch (e) {
    await mcpBridge?.closeAll();
    console.error(`[codemode] registry-init-failed: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(2);
  }

  if (opts.mode === 'list-tools') {
    try {
      const staticTools = registry.describe(opts.listFilter);
      const mcpTools = mcpBridge ? await mcpBridge.listAll(opts.listFilter) : [];
      console.log(safeJsonStringify({ tools: [...staticTools, ...mcpTools] }, 2));
    } catch (e) {
      console.error(`[codemode] list-tools-failed: ${e instanceof Error ? e.message : String(e)}`);
      process.exitCode = 1;
    } finally {
      await mcpBridge?.closeAll();
    }
    return;
  }

  let args = {};
  if (opts.argsJson !== undefined) {
    try {
      const parsed = JSON.parse(opts.argsJson);
      args = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { value: parsed };
    } catch {
      console.error('[codemode] invalid jsonArgs');
      process.exit(2);
    }
  }

  const programLabel = opts.mode === 'file' ? basename(opts.programPath) : opts.mode === 'code' ? 'inline' : 'stdin';
  const spillStem = opts.mode === 'file' ? basename(opts.programPath, '.mjs') : programLabel;

  const logs = [];
  const originalLog = console.log;
  console.log = (...parts) => logs.push(parts.map(formatLogPart).join(' '));

  const startedAt = new Date().toISOString();
  let result;
  let failed = false;
  let errorPayload;

  const outDir = resolve(process.env.CODEMODE_OUT_DIR ?? '.agent/out');
  const spill = createSpillHelper(outDir);

  try {
    if (opts.mode === 'file') {
      const url = `${pathToFileURL(resolve(opts.programPath)).href}?t=${Date.now()}`;
      const mod = await import(url);
      const run = mod.run ?? mod.default;
      if (typeof run !== 'function') {
        throw new Error('program must export run({ tools, args }) or a default function');
      }
      result = await run({ tools: registry, args, mapBounded, spill });
    } else if (opts.mode === 'code') {
      result = await executeSourceCode(opts.code, { tools: registry, args, spill });
    } else {
      const source = await readStdin();
      if (source.trim().length === 0) {
        throw new Error('stdin program is empty');
      }
      result = await executeSourceCode(source, { tools: registry, args, spill });
    }
  } catch (e) {
    failed = true;
    errorPayload = normalizeError(e);
  } finally {
    console.log = originalLog;
    await mcpBridge?.closeAll();
  }

  const finishedAt = new Date().toISOString();
  const stamp = startedAt.replace(/[:.]/g, '-');
  const suffix = `${process.pid}-${randomBytes(4).toString('hex')}`;

  let outPath = null;
  try {
    mkdirSync(outDir, { recursive: true, mode: 0o700 });
    outPath = resolve(outDir, `${spillStem}-${stamp}-${suffix}.json`);
  } catch (e) {
    console.error(`[codemode] spill-dir-failed: ${e instanceof Error ? e.message : String(e)}`);
  }

  const serialize = (spillPath) => {
    const envelope = {
      ok: !failed,
      version: VERSION,
      program: programLabel,
      startedAt,
      finishedAt,
      logs,
      ...(failed ? { error: errorPayload } : { result: result ?? null }),
      ...(spillPath ? { spill: { path: spillPath } } : {}),
    };
    try {
      return safeJsonStringify(envelope, 2);
    } catch (e) {
      failed = true;
      return safeJsonStringify(
        {
          ok: false,
          version: VERSION,
          program: programLabel,
          startedAt,
          finishedAt,
          logs,
          error: { kind: 'serialization', message: e instanceof Error ? e.message : String(e) },
          ...(spillPath ? { spill: { path: spillPath } } : {}),
        },
        2,
      );
    }
  };

  const maxChars = parseMaxChars();
  let text = serialize(null);
  if (outPath && text.length > maxChars) {
    text = serialize(outPath);
  }

  if (outPath) {
    try {
      writeFileSync(outPath, text, { mode: 0o600, flag: 'wx' });
    } catch (e) {
      console.error(`[codemode] spill-write-failed: ${e instanceof Error ? e.message : String(e)}`);
      outPath = null;
      text = serialize(null);
    }
  }

  const { text: shown, truncated } = boundOutput(text, maxChars);

  console.log(shown);
  if (truncated) {
    console.error(`[codemode] v${VERSION} output-limit: ${text.length} chars > ${maxChars}${outPath ? `; full output: ${outPath}` : ''}`);
  } else {
    console.error(`[codemode] v${VERSION} ${text.length} chars${outPath ? `; full output: ${outPath}` : ''}`);
  }
  if (failed) process.exitCode = 1;
}

if (isDirectCliRun()) {
  main();
}
