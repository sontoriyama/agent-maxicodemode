// MCP stdio front-end (dual-era: modern per-request _meta + legacy initialize).
// Exposes run_code / read_spill (and list_tools only when the embedded catalog
// does not fit) so a host can batch many tool calls in a single turn.
// stdout is the JSON-RPC transport: it is captured raw at import time and every
// diagnostic goes to stderr. This is a runner, not a sandbox.
import { createInterface } from 'node:readline';
import { boundOutput, createSpillHelper, executeProgram, parseMaxChars, readSpillPage, resolveOutDirConfig, safeJsonStringify } from './executor.mjs';
import { mergeSignals } from './core.mjs';
import { ToolCallError } from './tools.mjs';

const MODERN_VERSION = '2026-07-28';
const LEGACY_VERSIONS = ['2025-11-25', '2024-11-05'];
const SUPPORTED_VERSIONS = [MODERN_VERSION, ...LEGACY_VERSIONS];
export const DEFAULT_CATALOG_LIMIT_CHARS = 6000;
export const MAX_CATALOG_LIMIT_CHARS = 1_000_000;
const CATALOG_TIMEOUT_MS = 5000;
const FAILURE_BACKOFF_MS = 10000;
export const DEFAULT_RUN_TIMEOUT_MS = 120000;
const MAX_RUN_TIMEOUT_MS = 600000;
const MAX_LINE_CHARS = 16 * 1024 * 1024;

const SERVER_NAME = 'mcp-code-mode';
const SERVER_INSTRUCTIONS = [
  'Code-mode runner: call run_code with { code, args? } to execute JavaScript in a local Node process',
  '(not a sandbox). Inside the program use tools.<ns>.<tool>(input, opts), args, mapBounded(items, n, fn),',
  'execTool, execJson, listTools(filter) and callTool(name, args). Return a value and log with console.log;',
  'the envelope carries result, logs and, when too large, spill.path. Use read_spill only to page spilled text.',
].join(' ');

const rawStdoutWrite = process.stdout.write.bind(process.stdout);
const rawExit = process.exit.bind(process);

function clip(text, max) {
  if (max <= 0) return '';
  const str = String(text);
  return str.length <= max ? str : `${str.slice(0, max - 1)}…`;
}

function compareBinary(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function makeAllowMatcher(allowTools) {
  if (allowTools === null || allowTools === undefined) return () => true;
  const entries = Array.isArray(allowTools) ? allowTools.map((e) => String(e).trim()).filter(Boolean) : [];
  // An explicit but empty allow-list means "allow nothing", never "allow all".
  // Only an absent flag (null/undefined) keeps the filter disabled.
  if (entries.length === 0) return () => false;
  const exact = new Set();
  const prefixes = [];
  for (const entry of entries) {
    if (entry.endsWith('*')) prefixes.push(entry.slice(0, -1));
    else exact.add(entry);
  }
  return (name) => exact.has(name) || prefixes.some((prefix) => name.startsWith(prefix));
}

export function createScopedTools(registry, { signal, isAllowed = () => true } = {}) {
  const denied = (name) => new ToolCallError(name, `tool not allowed by --allow-tools: ${name}`);
  const bind = (name, fn) => (input = {}, opts) => {
    if (!isAllowed(name)) throw denied(name);
    return fn(input, { ...(opts ?? {}), signal: mergeSignals(signal, opts?.signal) });
  };
  // Wrap over a fresh, extensible target: the real registry is frozen, and a
  // Proxy over non-configurable properties must return the exact same value.
  const walk = (source, prefix) => {
    const target = Object.create(null);
    return new Proxy(target, {
      get(_target, prop) {
        if (typeof prop !== 'string') return undefined;
        if (prop === 'then' || prop === 'toJSON' || prop === '$$typeof') return undefined;
        const value = source[prop];
        const name = prefix ? `${prefix}.${prop}` : prop;
        if (typeof value === 'function') {
          if (prop === 'describe') return value;
          if (prop === 'call') {
            return (toolName, input, opts) => {
              const tool = String(toolName);
              if (!isAllowed(tool)) throw denied(tool);
              return value(tool, input, { ...(opts ?? {}), signal: mergeSignals(signal, opts?.signal) });
            };
          }
          return bind(name, value);
        }
        if (value && typeof value === 'object') return walk(value, name);
        return value;
      },
      has(_target, prop) {
        return typeof prop === 'string' && source[prop] !== undefined;
      },
      ownKeys() {
        return Reflect.ownKeys(source).filter((key) => typeof key === 'string');
      },
      getOwnPropertyDescriptor() {
        return { enumerable: true, configurable: true };
      },
    });
  };
  return walk(registry, '');
}

function schemaRunCode() {
  return {
    type: 'object',
    properties: {
      code: {
        type: 'string',
        description: 'JavaScript body. May return a value; `return` works at top level.',
      },
      args: { type: 'object', description: 'Value exposed as `args` inside the program.' },
      timeoutMs: { type: 'integer', minimum: 1, description: 'Hard timeout for this execution.' },
    },
    required: ['code'],
    additionalProperties: false,
  };
}

function schemaReadSpill() {
  return {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'File name or path inside CODEMODE_OUT_DIR.' },
      path: { type: 'string', description: 'Absolute path inside CODEMODE_OUT_DIR (from envelope spill.path).' },
      offset: { type: 'integer', minimum: 0, description: 'Character offset to start reading from.' },
      maxChars: { type: 'integer', minimum: 1, description: 'Maximum characters to return (default 20000).' },
    },
    additionalProperties: false,
  };
}

function schemaListTools() {
  return {
    type: 'object',
    properties: { filter: { type: 'string', description: 'Case-insensitive substring filter.' } },
    additionalProperties: false,
  };
}

export async function runMcpServer({
  version,
  registry,
  mcpBridge = null,
  outDir = resolveOutDirConfig(),
  alwaysSpill = false,
  allowTools = null,
  timeoutMs = DEFAULT_RUN_TIMEOUT_MS,
  catalogLimit = DEFAULT_CATALOG_LIMIT_CHARS,
}) {
  // stdout is the JSON-RPC transport. A finished or aborted program can still
  // fire timers or floating promises, and those writes must never reach the
  // transport. Divert process.stdout.write to stderr for the whole server
  // lifetime; during a run the executor replaces the same property to capture
  // into that run's logs and restores this diverter afterwards. The transport
  // itself uses the raw writer captured at import time, so it is unaffected.
  const stderrWrite = process.stderr.write.bind(process.stderr);
  process.stdout.write = (chunk, encoding, callback) => {
    if (typeof encoding === 'function') {
      stderrWrite(chunk, encoding);
    } else if (encoding !== undefined) {
      stderrWrite(chunk, encoding, callback);
    } else {
      stderrWrite(chunk, callback);
    }
    return true;
  };

  const isAllowed = makeAllowMatcher(allowTools);
  const spill = createSpillHelper(outDir);
  const aliasTools = new Map();
  const aliasFailures = new Map();
  const inflight = new Map();
  // Readline can emit several buffered lines in one tick, so a
  // notifications/cancelled can arrive before the request it targets has
  // registered its controller. Remember those ids and honour them on start.
  const cancelledEarly = new Set();
  let catalogInFlight = null;
  let legacyInitialized = false;
  let shuttingDown = false;
  let queueTail = Promise.resolve();
  let writeChain = Promise.resolve();
  let readline = null;

  function send(payload) {
    if (shuttingDown) return writeChain;
    const line = `${JSON.stringify(payload)}\n`;
    writeChain = writeChain
      .then(() => new Promise((resolveWrite) => {
        rawStdoutWrite(line, () => resolveWrite());
      }))
      .catch(() => {});
    return writeChain;
  }

  const ok = (id, result) => send({ jsonrpc: '2.0', id, result });
  const fail = (id, code, message, data) => send({
    jsonrpc: '2.0',
    id,
    error: { code, message, ...(data !== undefined ? { data } : {}) },
  });
  const toolText = (id, text, isError = false) => ok(id, {
    resultType: 'complete',
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
  });
  const toolError = (id, message) => toolText(id, message, true);

  // executeProgram spills oversized envelopes to disk; never hand an oversized
  // text verbatim to the host: return a small, valid-JSON envelope that points
  // at the spill file instead.
  function boundRunText(outcome) {
    if (!outcome.spillPath && outcome.spillError) {
      stderrWrite(`[codemode] spill-failed: ${outcome.spillError}\n`);
    }
    if (outcome.text.length <= outcome.maxChars) return outcome.text;
    if (!outcome.spillPath) return boundOutput(outcome.text, outcome.maxChars).text;

    const { envelope } = outcome;
    const core = {
      ok: outcome.ok,
      ...(outcome.ok ? {} : { error: envelope.error }),
      truncated: true,
      totalChars: outcome.text.length,
      spill: { path: outcome.spillPath },
    };
    const full = {
      version: envelope.version,
      program: envelope.program,
      startedAt: envelope.startedAt,
      finishedAt: envelope.finishedAt,
      logs: envelope.logs,
      hint: 'Output exceeded CODEMODE_MAX_OUTPUT_CHARS; page spill.path with read_spill.',
      ...core,
    };
    for (const candidate of [full, core]) {
      const text = safeJsonStringify(candidate);
      if (text.length <= outcome.maxChars) return text;
    }
    return boundOutput(safeJsonStringify(core), outcome.maxChars).text;
  }

  function parseModernMeta(params) {
    const meta = params && typeof params === 'object' ? params._meta : undefined;
    if (!meta || typeof meta !== 'object') return null;
    const protocolVersion = meta['io.modelcontextprotocol/protocolVersion'];
    const clientCapabilities = meta['io.modelcontextprotocol/clientCapabilities'];
    if (typeof protocolVersion !== 'string') return null;
    if (!clientCapabilities || typeof clientCapabilities !== 'object') return null;
    const clientInfo = meta['io.modelcontextprotocol/clientInfo'];
    return {
      protocolVersion,
      clientInfo: clientInfo && typeof clientInfo === 'object' ? clientInfo : undefined,
    };
  }

  // Returns null when the request is acceptable, or an error tuple.
  // Deliberately synchronous: tools/call must reach its AbortController
  // registration before the event loop can deliver a cancellation for it.
  function rejectEra(id, params) {
    const hasMeta = params && typeof params === 'object' && params._meta !== undefined;
    if (hasMeta) {
      const meta = parseModernMeta(params);
      if (!meta) {
        fail(id, -32602, 'Invalid params: params._meta requires io.modelcontextprotocol/protocolVersion and io.modelcontextprotocol/clientCapabilities');
        return true;
      }
      if (meta.protocolVersion !== MODERN_VERSION) {
        fail(id, -32022, 'Unsupported protocol version', {
          supported: [MODERN_VERSION],
          requested: meta.protocolVersion,
        });
        return true;
      }
      return false;
    }
    if (legacyInitialized) return false;
    fail(id, -32602, 'Invalid params: missing params._meta (io.modelcontextprotocol/protocolVersion, io.modelcontextprotocol/clientCapabilities) or a prior initialize handshake');
    return true;
  }

  function discoverResult() {
    return {
      resultType: 'complete',
      supportedVersions: SUPPORTED_VERSIONS,
      capabilities: { tools: {} },
      _meta: {
        'io.modelcontextprotocol/serverInfo': { name: SERVER_NAME, version },
      },
      instructions: SERVER_INSTRUCTIONS,
      ttlMs: 3600000,
      cacheScope: 'public',
    };
  }

  function initializeResult(params) {
    const requested = params?.protocolVersion;
    return {
      resultType: 'complete',
      protocolVersion: LEGACY_VERSIONS.includes(requested) ? requested : LEGACY_VERSIONS[0],
      capabilities: { tools: {} },
      serverInfo: { name: SERVER_NAME, version },
      instructions: SERVER_INSTRUCTIONS,
    };
  }

  async function refreshCatalog() {
    const aliases = mcpBridge ? mcpBridge.aliases : [];
    const now = Date.now();
    const pending = [];
    for (const alias of aliases) {
      const failedAt = aliasFailures.get(alias);
      if (failedAt !== undefined && now - failedAt < FAILURE_BACKOFF_MS) continue;
      pending.push((async () => {
        try {
          const tools = await mcpBridge.getClient(alias).listTools({ timeout: CATALOG_TIMEOUT_MS });
          aliasTools.set(alias, tools);
          aliasFailures.delete(alias);
        } catch {
          aliasFailures.set(alias, Date.now());
        }
      })());
    }
    if (pending.length > 0) await Promise.allSettled(pending);
  }

  async function ensureCatalog() {
    if (catalogInFlight) return catalogInFlight;
    catalogInFlight = (async () => {
      await refreshCatalog();
      const staticEntries = typeof registry.describe === 'function' ? registry.describe() : [];
      const upstreamEntries = [];
      for (const alias of mcpBridge ? mcpBridge.aliases : []) {
        const tools = aliasTools.get(alias);
        if (Array.isArray(tools)) upstreamEntries.push(...tools);
      }
      return [...staticEntries, ...upstreamEntries]
        .filter((entry) => isAllowed(entry.name))
        .sort((a, b) => compareBinary(String(a.name ?? ''), String(b.name ?? '')));
    })();
    try {
      return await catalogInFlight;
    } finally {
      catalogInFlight = null;
    }
  }

  function formatParams(params) {
    if (!params || typeof params !== 'object') return '';
    return Object.entries(params).map(([key, label]) => `${key}: ${label}`).join(', ');
  }

  function catalogText(entries) {
    return entries
      .map((entry) => {
        const params = formatParams(entry.params);
        const description = entry.description ? ` — ${clip(entry.description, 110)}` : '';
        return `- ${entry.name}(${params})${description}`;
      })
      .join('\n');
  }

  async function wireTools() {
    const base = [
      'Run a JavaScript program in a local Node process (NOT a sandbox) and get one bounded envelope back.',
      'Inside: tools.<ns>.<tool>(input, opts), args, mapBounded(items, limit, fn), execTool, execJson, spill.read(), listTools(filter), callTool(name, args, opts).',
      'Return a value; console.log is captured; oversized output spills to disk (page it with read_spill).',
    ].join('\n');

    const effectiveLimit = Number.isInteger(catalogLimit) && catalogLimit >= 0
      ? Math.min(catalogLimit, MAX_CATALOG_LIMIT_CHARS)
      : DEFAULT_CATALOG_LIMIT_CHARS;

    if (effectiveLimit === 0) {
      return [
        {
          name: 'run_code',
          title: 'Run a code-mode program',
          description: `${base}\nUpstream tools are not embedded (--catalog-limit 0); call list_tools or listTools() inside run_code to discover callable tools.`,
          inputSchema: schemaRunCode(),
        },
        {
          name: 'read_spill',
          title: 'Page spilled output',
          description: 'Read a spilled envelope in chunks. Last resort: prefer returning summaries from run_code. Returns { text, totalChars, offset, truncated, nextOffset }; nextOffset is null at the end.',
          inputSchema: schemaReadSpill(),
        },
        {
          name: 'list_tools',
          title: 'List callable tools',
          description: 'List callable tools with compact parameter hints. Use this (or listTools() inside run_code) to discover upstream tools on demand.',
          inputSchema: schemaListTools(),
        },
      ];
    }

    const entries = await ensureCatalog();
    const catalog = catalogText(entries);
    const notice = '\n… catalog truncated; call list_tools for the full list.';
    const header = '\nTool catalog (hint, not a limit — listTools()/callTool() work for anything reachable):\n';
    const partialHeader = '\nTool catalog (partial — call list_tools for the rest):\n';
    const unavailable = (mcpBridge ? mcpBridge.aliases : [])
      .filter((alias) => !aliasTools.has(alias) && aliasFailures.has(alias));
    const failureNote = unavailable.length > 0
      ? `\nUnavailable upstreams: ${unavailable.join(', ')} (retried with backoff).`
      : '';
    const available = effectiveLimit - base.length - failureNote.length;
    const embedded = entries.length === 0 || catalog.length + header.length <= available;
    let tail;
    if (entries.length === 0) {
      tail = '\nNo tools beyond run_code are exposed; use args/execTool or ask the host to add --mcp upstreams.';
    } else if (embedded) {
      tail = header + catalog;
    } else {
      const budget = Math.max(0, available - partialHeader.length - notice.length);
      tail = budget > 0
        ? `${partialHeader}${clip(catalog, budget)}${notice}`
        : '\nCatalog omitted (exceeds --catalog-limit); call list_tools for the full list.';
    }
    const runCodeDescription = base + tail + failureNote;

    const tools = [
      {
        name: 'run_code',
        title: 'Run a code-mode program',
        description: runCodeDescription,
        inputSchema: schemaRunCode(),
      },
      {
        name: 'read_spill',
        title: 'Page spilled output',
        description: 'Read a spilled envelope in chunks. Last resort: prefer returning summaries from run_code. Returns { text, totalChars, offset, truncated, nextOffset }; nextOffset is null at the end.',
        inputSchema: schemaReadSpill(),
      },
    ];
    if (!embedded) {
      tools.push({
        name: 'list_tools',
        title: 'List callable tools',
        description: 'List callable tools with compact parameter hints. The catalog was too large to embed in run_code, so use this once.',
        inputSchema: schemaListTools(),
      });
    }
    return tools;
  }

  function enqueueRun(task) {
    const run = queueTail.then(task);
    queueTail = run.then(() => {}, () => {});
    return run;
  }

  function clampTimeout(value) {
    const max = Number.isInteger(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, MAX_RUN_TIMEOUT_MS) : DEFAULT_RUN_TIMEOUT_MS;
    const n = Number(value);
    if (!Number.isInteger(n) || n <= 0) return max;
    return Math.min(n, MAX_RUN_TIMEOUT_MS);
  }

  async function handleRunCode(id, args) {
    const code = typeof args?.code === 'string' ? args.code : '';
    if (code.trim().length === 0) {
      return toolError(id, 'run_code requires a non-empty "code" string');
    }
    const controller = new AbortController();
    inflight.set(id, controller);
    if (cancelledEarly.delete(id)) {
      controller.abort(new Error('run_code cancelled by client'));
    }
    try {
      const outcome = await enqueueRun(async () => {
        if (controller.signal.aborted) {
          throw new Error('run_code was cancelled before it started');
        }
        const runTimeoutMs = clampTimeout(args?.timeoutMs);
        // Abort the same controller the scoped tools and callTool receive, so a
        // hard timeout also cancels in-flight upstream MCP requests instead of
        // leaving them running with no notifications/cancelled.
        const timeoutTimer = setTimeout(() => {
          controller.abort(new Error(`run_code timed out after ${runTimeoutMs}ms`));
        }, runTimeoutMs);
        timeoutTimer.unref?.();
        try {
          const scopeTools = createScopedTools(registry, { signal: controller.signal, isAllowed });
          return await executeProgram({
            mode: 'code',
            source: code,
            args: args?.args && typeof args.args === 'object' ? args.args : {},
            registry: scopeTools,
            spill,
            outDir,
            alwaysSpill,
            label: 'run_code',
            spillStem: 'run_code',
            version,
            maxChars: parseMaxChars(),
            timeoutMs: runTimeoutMs,
            signal: controller.signal,
            isolateProcess: true,
            listTools: async (filter) => {
              const entries = await ensureCatalog();
              const needle = filter ? String(filter).toLowerCase() : null;
              return entries
                .filter((entry) => !needle
                  || entry.name.toLowerCase().includes(needle)
                  || String(entry.description ?? '').toLowerCase().includes(needle))
                .map((entry) => ({ name: entry.name, description: entry.description, params: entry.params }));
            },
            callTool: async (name, input, opts) => {
              if (!isAllowed(String(name))) {
                throw new ToolCallError(String(name), `tool not allowed by --allow-tools: ${name}`);
              }
              return registry.call(String(name), input ?? {}, {
                ...(opts ?? {}),
                signal: mergeSignals(controller.signal, opts?.signal),
              });
            },
          });
        } finally {
          clearTimeout(timeoutTimer);
        }
      });
      return toolText(id, boundRunText(outcome), !outcome.ok);
    } catch (e) {
      return toolError(id, e instanceof Error ? e.message : String(e));
    } finally {
      inflight.delete(id);
    }
  }

  async function handleReadSpill(id, args) {
    try {
      const page = readSpillPage(outDir, {
        name: typeof args?.name === 'string' ? args.name : undefined,
        path: typeof args?.path === 'string' ? args.path : undefined,
        offset: args?.offset,
        maxChars: args?.maxChars,
      });
      return toolText(id, JSON.stringify(page));
    } catch (e) {
      return toolError(id, e instanceof Error ? e.message : String(e));
    }
  }

  async function handleToolCall(id, params) {
    const name = params?.name;
    const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    if (typeof name !== 'string' || name.length === 0) {
      return fail(id, -32602, 'Invalid params: tools/call requires a tool name');
    }
    if (name === 'run_code') return handleRunCode(id, args);
    if (name === 'read_spill') return handleReadSpill(id, args);
    if (name === 'list_tools') {
      const entries = await ensureCatalog();
      const needle = args?.filter ? String(args.filter).toLowerCase() : null;
      const filtered = needle
        ? entries.filter((entry) => entry.name.toLowerCase().includes(needle)
          || String(entry.description ?? '').toLowerCase().includes(needle))
        : entries;
      return toolText(id, JSON.stringify({ tools: filtered }));
    }
    return fail(id, -32602, `Unknown tool: ${name}`);
  }

  function cancelRequest(requestId) {
    const controller = inflight.get(requestId);
    if (controller) {
      controller.abort(new Error('run_code cancelled by client'));
      return;
    }
    if (cancelledEarly.size >= 256) {
      cancelledEarly.delete(cancelledEarly.values().next().value);
    }
    cancelledEarly.add(requestId);
  }

  async function dispatch(line) {
    if (line.length > MAX_LINE_CHARS) {
      return fail(null, -32600, 'Request too large');
    }
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return fail(null, -32700, 'Parse error');
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return fail(msg?.id ?? null, -32600, 'Invalid Request');
    }

    const id = msg.id;
    const isRequest = id !== undefined && id !== null;
    const params = msg.params && typeof msg.params === 'object' ? msg.params : {};

    if (!isRequest) {
      if (msg.method === 'notifications/cancelled') cancelRequest(params.requestId);
      return undefined;
    }

    try {
      switch (msg.method) {
        case 'initialize':
          legacyInitialized = true;
          return ok(id, initializeResult(params));
        case 'ping':
          if (rejectEra(id, params)) return undefined;
          return ok(id, { resultType: 'complete' });
        case 'server/discover': {
          if (rejectEra(id, params)) return undefined;
          return ok(id, discoverResult());
        }
        case 'tools/list':
          if (rejectEra(id, params)) return undefined;
          return ok(id, { resultType: 'complete', tools: await wireTools() });
        case 'tools/call':
          if (rejectEra(id, params)) return undefined;
          return handleToolCall(id, params);
        default:
          return fail(id, -32601, `Method not found: ${msg.method}`);
      }
    } catch (e) {
      return fail(id, -32603, `Internal error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  readline = createInterface({ input: process.stdin, crlfDelay: Infinity });
  readline.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    dispatch(trimmed).catch((e) => {
      process.stderr.write(`[codemode] mcp-dispatch-failed: ${e instanceof Error ? e.message : String(e)}\n`);
    });
  });

  async function shutdown(code = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    try { readline?.close(); } catch {}
    for (const controller of inflight.values()) {
      try { controller.abort(new Error('server shutting down')); } catch {}
    }
    try { await mcpBridge?.closeAll(); } catch {}
    process.exitCode = code;
    rawExit(code);
  }

  readline.on('close', () => { void shutdown(0); });
  process.on('SIGINT', () => { void shutdown(0); });
  process.on('SIGTERM', () => { void shutdown(0); });
  process.on('beforeExit', () => { if (!shuttingDown) void shutdown(0); });

  await new Promise(() => {});
}
