// Shared execution core: own the console capture, spill envelope and optional
// timeout/abort so the CLI front-end (run.mjs) and the MCP front-end
// (mcp-server.mjs) run exactly the same program semantics.
import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspect } from 'node:util';
import { execJson, execTool, mapBounded, ToolCallError } from './tools.mjs';

export const DEFAULT_MAX_CHARS = 32000;

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const MODULE_SYNTAX_RE = /cannot use import statement outside a module|unexpected token 'export'|cannot use 'import\.meta' outside a module/i;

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

export function normalizeError(err) {
  if (err instanceof ToolCallError) {
    return { kind: 'tool-call', toolName: err.toolName, message: err.message };
  }
  if (err instanceof Error) {
    return { kind: 'exception', message: err.message };
  }
  return { kind: 'exception', message: formatLogPart(err) };
}

function resolveSpillTarget(baseDir, nameOrPath) {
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
      if (parsed && parsed.ok !== false) return file.path;
    }
    return files[0].path;
  }
  const target = resolve(baseDir, String(nameOrPath));
  const rel = relative(baseDir, target);
  if (rel === '' || rel === '.' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error('spill.read path must stay inside CODEMODE_OUT_DIR');
  }
  return target;
}

export function createSpillHelper(outDir = resolve(process.env.CODEMODE_OUT_DIR ?? '.agent/out')) {
  const baseDir = resolve(outDir);
  return Object.freeze({
    dir: baseDir,
    read(nameOrPath) {
      return JSON.parse(readFileSync(resolveSpillTarget(baseDir, nameOrPath), 'utf8'));
    },
  });
}

export function readSpillPage(outDir, { name, path, offset = 0, maxChars = 20000 } = {}) {
  const baseDir = resolve(outDir);
  const target = resolveSpillTarget(baseDir, name ?? path);
  const text = readFileSync(target, 'utf8');
  const totalChars = text.length;
  const requested = Number(offset);
  const start = Number.isInteger(requested) && requested > 0
    ? Math.min(requested, totalChars)
    : 0;
  const limit = Number.isInteger(maxChars) && maxChars > 0 ? maxChars : 20000;
  const end = Math.min(totalChars, start + limit);
  return {
    text: text.slice(start, end),
    totalChars,
    offset: start,
    truncated: end < totalChars,
    nextOffset: end < totalChars ? end : null,
  };
}

async function importModuleSource(code, scope) {
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`;
  const mod = await import(dataUrl);
  const run = mod.run ?? mod.default;
  if (typeof run !== 'function') {
    throw new Error('program must export run({ tools, args }) or a default function');
  }
  return run(scope);
}

async function executeSourceCode(code, scope) {
  let fn;
  try {
    fn = new AsyncFunction(
      'tools',
      'args',
      'mapBounded',
      'execTool',
      'execJson',
      'spill',
      'listTools',
      'callTool',
      code,
    );
  } catch (err) {
    if (!(err instanceof SyntaxError) || !MODULE_SYNTAX_RE.test(err.message)) throw err;
    return importModuleSource(code, scope);
  }
  return fn(
    scope.tools,
    scope.args,
    mapBounded,
    execTool,
    execJson,
    scope.spill,
    scope.listTools,
    scope.callTool,
  );
}

export async function executeProgram({
  mode,
  source,
  programPath,
  args = {},
  registry,
  spill,
  outDir = resolve(process.env.CODEMODE_OUT_DIR ?? '.agent/out'),
  label = 'inline',
  spillStem = label,
  version,
  maxChars = parseMaxChars(),
  timeoutMs,
  signal,
  listTools,
  callTool,
  isolateProcess = false,
  emptySourceMessage,
  sourceError,
  log = (line) => console.error(line),
} = {}) {
  const logs = [];
  const startedAt = new Date().toISOString();
  let result;
  let failed = false;
  let errorPayload;

  const originalLog = console.log;
  const originalWrite = process.stdout.write;
  const originalExit = process.exit;

  console.log = (...parts) => logs.push(parts.map(formatLogPart).join(' '));
  if (isolateProcess) {
    process.stdout.write = (chunk, encoding, callback) => {
      logs.push(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk));
      if (typeof encoding === 'function') encoding();
      else if (typeof callback === 'function') callback();
      return true;
    };
    process.exit = (code) => {
      throw new Error(`process.exit(${code ?? 0}) is not allowed inside run_code`);
    };
  }

  const controller = new AbortController();
  let timer = null;
  const abortFromOutside = () => controller.abort(signal.reason);
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener('abort', abortFromOutside, { once: true });
  }
  if (Number.isInteger(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      controller.abort(new Error(`run_code timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
  }

  const scope = {
    tools: registry,
    args,
    spill,
    listTools,
    callTool,
  };

  try {
    const programPromise = (async () => {
      if (sourceError) throw sourceError;
      if (emptySourceMessage && String(source ?? '').trim().length === 0) {
        throw new Error(emptySourceMessage);
      }
      if (mode === 'file') {
        const url = `${pathToFileURL(resolve(programPath)).href}?t=${Date.now()}`;
        const mod = await import(url);
        const run = mod.run ?? mod.default;
        if (typeof run !== 'function') {
          throw new Error('program must export run({ tools, args }) or a default function');
        }
        return run(scope);
      }
      return executeSourceCode(source, scope);
    })();

    const aborted = new Promise((_resolve, reject) => {
      if (controller.signal.aborted) {
        reject(controller.signal.reason ?? new Error('aborted'));
        return;
      }
      controller.signal.addEventListener(
        'abort',
        () => reject(controller.signal.reason ?? new Error('aborted')),
        { once: true },
      );
    });
    programPromise.catch(() => {});
    result = await Promise.race([programPromise, aborted]);
  } catch (e) {
    failed = true;
    errorPayload = normalizeError(e);
  } finally {
    if (timer) clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', abortFromOutside);
    console.log = originalLog;
    if (isolateProcess) {
      process.stdout.write = originalWrite;
      process.exit = originalExit;
    }
  }

  const finishedAt = new Date().toISOString();
  const stamp = startedAt.replace(/[:.]/g, '-');
  const suffix = `${process.pid}-${randomBytes(4).toString('hex')}`;

  let outPath = null;
  try {
    mkdirSync(outDir, { recursive: true, mode: 0o700 });
    outPath = resolve(outDir, `${spillStem}-${stamp}-${suffix}.json`);
  } catch (e) {
    log(`[codemode] spill-dir-failed: ${e instanceof Error ? e.message : String(e)}`);
  }

  const serialize = (spillPath) => {
    const envelope = {
      ok: !failed,
      version,
      program: label,
      startedAt,
      finishedAt,
      logs,
      ...(failed ? { error: errorPayload } : { result: result ?? null }),
      ...(spillPath ? { spill: { path: spillPath } } : {}),
    };
    try {
      return { envelope, text: safeJsonStringify(envelope, 2) };
    } catch (e) {
      failed = true;
      const fallback = {
        ok: false,
        version,
        program: label,
        startedAt,
        finishedAt,
        logs,
        error: { kind: 'serialization', message: e instanceof Error ? e.message : String(e) },
        ...(spillPath ? { spill: { path: spillPath } } : {}),
      };
      return { envelope: fallback, text: safeJsonStringify(fallback, 2) };
    }
  };

  let serialized = serialize(null);
  if (outPath && serialized.text.length > maxChars) {
    serialized = serialize(outPath);
  }

  if (outPath) {
    try {
      writeFileSync(outPath, serialized.text, { mode: 0o600, flag: 'wx' });
    } catch (e) {
      log(`[codemode] spill-write-failed: ${e instanceof Error ? e.message : String(e)}`);
      outPath = null;
      serialized = serialize(null);
    }
  }

  return {
    ok: !failed,
    envelope: serialized.envelope,
    text: serialized.text,
    logs,
    spillPath: outPath,
    truncated: Boolean(outPath) && serialized.text.length > maxChars,
    maxChars,
    startedAt,
    finishedAt,
  };
}
