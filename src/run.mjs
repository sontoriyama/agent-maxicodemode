#!/usr/bin/env node
// Local code-mode runner: one fresh Node process per program.
// Only the program's returned value and console.log output are captured into the envelope.
// Full output is spilled to CODEMODE_OUT_DIR (default: .agent/out/).
// NOTE: This is a workflow/output-bounding runner, NOT a security sandbox.
import { randomBytes } from 'node:crypto';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inspect } from 'node:util';
import { ToolCallError, tools } from './tools.mjs';

export const DEFAULT_MAX_CHARS = 32000;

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

function isDirectCliRun() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
  }
}

async function main() {
  const [, , programPath, argsJson] = process.argv;
  if (!programPath) {
    console.error('usage: agent-maxicodemode <program.mjs> [jsonArgs]');
    process.exit(2);
  }

  let args = {};
  if (argsJson !== undefined) {
    try {
      const parsed = JSON.parse(argsJson);
      args = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { value: parsed };
    } catch {
      console.error('[codemode] invalid jsonArgs');
      process.exit(2);
    }
  }

  const logs = [];
  const originalLog = console.log;
  console.log = (...parts) => logs.push(parts.map(formatLogPart).join(' '));

  const startedAt = new Date().toISOString();
  let result;
  let failed = false;
  let errorPayload;

  try {
    const url = `${pathToFileURL(resolve(programPath)).href}?t=${Date.now()}`;
    const mod = await import(url);
    const run = mod.run ?? mod.default;
    if (typeof run !== 'function') {
      throw new Error('program must export run({ tools, args }) or a default function');
    }
    result = await run({ tools, args });
  } catch (e) {
    failed = true;
    errorPayload = normalizeError(e);
  } finally {
    console.log = originalLog;
  }

  const envelope = {
    ok: !failed,
    program: basename(programPath),
    startedAt,
    finishedAt: new Date().toISOString(),
    logs,
    ...(failed ? { error: errorPayload } : { result: result ?? null }),
  };

  let text;
  try {
    text = safeJsonStringify(envelope, 2);
  } catch (e) {
    failed = true;
    text = safeJsonStringify(
      {
        ok: false,
        program: basename(programPath),
        startedAt,
        finishedAt: new Date().toISOString(),
        logs,
        error: { kind: 'serialization', message: e instanceof Error ? e.message : String(e) },
      },
      2,
    );
  }

  const maxChars = parseMaxChars();
  const { text: shown, truncated } = boundOutput(text, maxChars);

  let outPath = null;
  try {
    const outDir = resolve(process.env.CODEMODE_OUT_DIR ?? '.agent/out');
    mkdirSync(outDir, { recursive: true, mode: 0o700 });
    const stamp = startedAt.replace(/[:.]/g, '-');
    const suffix = `${process.pid}-${randomBytes(4).toString('hex')}`;
    const candidatePath = resolve(outDir, `${basename(programPath, '.mjs')}-${stamp}-${suffix}.json`);
    writeFileSync(candidatePath, text, { mode: 0o600, flag: 'wx' });
    outPath = candidatePath;
  } catch (e) {
    console.error(`[codemode] spill-write-failed: ${e instanceof Error ? e.message : String(e)}`);
  }

  console.log(shown);
  if (truncated) {
    console.error(`[codemode] output-limit: ${text.length} chars > ${maxChars}${outPath ? `; full output: ${outPath}` : ''}`);
  } else {
    console.error(`[codemode] ${text.length} chars${outPath ? `; full output: ${outPath}` : ''}`);
  }
  if (failed) process.exitCode = 1;
}

if (isDirectCliRun()) {
  main();
}
