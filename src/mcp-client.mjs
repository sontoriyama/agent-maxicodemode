// Zero-dependency stdio MCP (JSON-RPC 2.0 over NDJSON) client with lazy-spawn,
// AbortSignal cancellation (notifications/cancelled), dirty-stdout tolerance,
// schema compaction, and clean shutdown.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ToolCallError } from './core.mjs';

const SAFE_ALIAS_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;
const RESERVED_ALIASES = new Set(['__proto__', 'prototype', 'constructor', 'describe', 'call', 'close', 'list']);
const DEFAULT_TIMEOUT_MS = 60000;
const MAX_LIST_PAGES = 20;
const PROTOCOL_VERSION = '2024-11-05';

export function validateMcpAlias(alias) {
  if (typeof alias !== 'string' || !SAFE_ALIAS_RE.test(alias) || RESERVED_ALIASES.has(alias)) {
    throw new Error(`invalid MCP server alias: ${alias}`);
  }
  return alias;
}

function tokenizeCommand(raw) {
  const tokens = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === '\\' && quote === '"' && raw[i + 1] === '"') {
        current += raw[++i];
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (quote) throw new Error(`unterminated quote in --mcp command: ${raw}`);
  if (current.length > 0) tokens.push(current);
  return tokens;
}

export function parseMcpInlineSpec(spec) {
  if (typeof spec !== 'string' || !spec.includes('=')) {
    throw new Error(`--mcp expects "alias=command [args...]", got: ${spec}`);
  }
  const eq = spec.indexOf('=');
  const alias = validateMcpAlias(spec.slice(0, eq).trim());
  const parts = tokenizeCommand(spec.slice(eq + 1).trim());
  if (parts.length === 0) {
    throw new Error(`--mcp "${alias}" requires a non-empty command`);
  }
  return { alias, config: { command: parts[0], args: parts.slice(1) } };
}

export function loadMcpConfig(configPath) {
  const fullPath = resolve(configPath);
  const parsed = JSON.parse(readFileSync(fullPath, 'utf8'));
  const rawServers = parsed?.mcpServers ?? parsed?.servers;
  if (!rawServers || typeof rawServers !== 'object' || Array.isArray(rawServers)) {
    throw new Error('MCP config must contain an "mcpServers" object');
  }
  const servers = Object.create(null);
  for (const [alias, cfg] of Object.entries(rawServers)) {
    validateMcpAlias(alias);
    if (!cfg || typeof cfg.command !== 'string' || cfg.command.trim().length === 0) {
      throw new Error(`MCP server "${alias}" must specify a non-empty "command"`);
    }
    servers[alias] = {
      command: cfg.command,
      args: Array.isArray(cfg.args) ? cfg.args.map(String) : [],
      env: cfg.env && typeof cfg.env === 'object' ? { ...cfg.env } : undefined,
      cwd: typeof cfg.cwd === 'string' ? cfg.cwd : undefined,
      timeout: Number.isInteger(cfg.timeout) && cfg.timeout > 0 ? cfg.timeout : DEFAULT_TIMEOUT_MS,
    };
  }
  return servers;
}

export function compactInputSchema(schema) {
  if (!schema || typeof schema !== 'object') return {};
  const props = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const out = {};
  for (const [name, prop] of Object.entries(props)) {
    if (!prop || typeof prop !== 'object') {
      out[name] = required.has(name) ? 'any (required)' : 'any (optional)';
      continue;
    }
    let typeLabel = 'any';
    if (Array.isArray(prop.enum) && prop.enum.length > 0) {
      typeLabel = prop.enum.slice(0, 6).map(String).join('|') + (prop.enum.length > 6 ? '|...' : '');
    } else if (Array.isArray(prop.anyOf) && prop.anyOf.length > 0) {
      typeLabel = prop.anyOf.map((s) => s?.type || 'any').slice(0, 4).join('|');
    } else if (prop.type === 'array') {
      typeLabel = `${prop.items?.type || 'any'}[]`;
    } else if (typeof prop.type === 'string') {
      typeLabel = prop.type;
    }
    const reqTag = required.has(name)
      ? 'required'
      : prop.default !== undefined
        ? `default: ${JSON.stringify(prop.default)}`
        : 'optional';
    const desc = typeof prop.description === 'string' && prop.description.trim()
      ? ` — ${prop.description.trim().slice(0, 72)}`
      : '';
    out[name] = `${typeLabel} (${reqTag})${desc}`;
  }
  return out;
}

function unwrapMcpResult(toolName, result) {
  if (!result || typeof result !== 'object') return result ?? null;
  if (result.isError) {
    const firstText = Array.isArray(result.content)
      ? result.content.find((c) => c?.type === 'text' && typeof c.text === 'string')?.text
      : undefined;
    throw new ToolCallError(toolName, firstText || 'MCP tool returned isError=true');
  }
  if (result.structuredContent !== undefined) return result.structuredContent;
  if (Array.isArray(result.content) && result.content.length === 1 && result.content[0]?.type === 'text') {
    const text = result.content[0].text;
    const trimmed = typeof text === 'string' ? text.trim() : '';
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        return JSON.parse(trimmed);
      } catch {
        return text;
      }
    }
    return text;
  }
  return result.content ?? result;
}

export class McpStdioClient {
  constructor(alias, config, { verbose = false } = {}) {
    this.alias = validateMcpAlias(alias);
    this.config = config;
    this.verbose = verbose || process.env.CODEMODE_MCP_VERBOSE === '1';
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = '';
    this.readyPromise = null;
    this.closed = false;
  }

  _spawnIfNeeded() {
    if (this.child) return;
    if (this.closed) {
      throw new ToolCallError(`mcp.${this.alias}`, 'MCP client is closed');
    }
    const child = spawn(this.config.command, this.config.args ?? [], {
      cwd: this.config.cwd,
      env: this.config.env ? { ...process.env, ...this.config.env } : process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
    });
    this.child = child;

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => this._onStdoutChunk(chunk));

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      if (this.verbose) process.stderr.write(`[mcp:${this.alias}:stderr] ${chunk}`);
    });

    child.on('error', (err) => {
      this._failAll(new ToolCallError(`mcp.${this.alias}`, `spawn failed: ${err.message}`));
    });

    child.on('exit', (code, signal) => {
      const reason = signal ? `signal ${signal}` : `code ${code}`;
      this._failAll(new ToolCallError(`mcp.${this.alias}`, `MCP server exited unexpectedly (${reason})`));
      this.child = null;
      this.readyPromise = null;
    });
  }

  _onStdoutChunk(chunk) {
    this.buffer += chunk;
    let idx;
    while ((idx = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, idx).replace(/\r$/, '').trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        // Tolerate dirty stdout (banners/logs) without crashing JSON-RPC framing
        if (this.verbose) {
          process.stderr.write(`[mcp:${this.alias}:stdout-ignored] ${line.slice(0, 160)}\n`);
        }
        continue;
      }
      if (msg && typeof msg === 'object' && msg.id !== undefined && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        entry.cleanup();
        if (msg.error) {
          const errMsg = msg.error.message || JSON.stringify(msg.error);
          entry.reject(new ToolCallError(entry.toolName, errMsg));
        } else {
          entry.resolve(msg.result);
        }
      }
    }
  }

  _failAll(err) {
    for (const [id, entry] of this.pending.entries()) {
      this.pending.delete(id);
      entry.cleanup();
      entry.reject(err);
    }
  }

  _send(payload) {
    if (!this.child || !this.child.stdin || this.child.stdin.destroyed) {
      throw new ToolCallError(`mcp.${this.alias}`, 'MCP server stdin is not writable');
    }
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  _request(toolName, method, params, opts) {
    const timeout = opts?.timeout;
    const signal = opts?.signal;
    this._spawnIfNeeded();
    if (signal?.aborted) {
      return Promise.reject(new ToolCallError(toolName, 'aborted'));
    }

    const id = this.nextId++;
    const ms = Number.isInteger(timeout) && timeout > 0
      ? timeout
      : (this.config.timeout ?? DEFAULT_TIMEOUT_MS);

    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        cleanup();
        try {
          this._send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: 'timeout' } });
        } catch {}
        rejectPromise(new ToolCallError(toolName, `MCP request "${method}" timed out after ${ms}ms`));
      }, ms);
      timer.unref?.();

      const onAbort = () => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        cleanup();
        try {
          this._send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: 'aborted' } });
        } catch {}
        rejectPromise(new ToolCallError(toolName, `MCP request "${method}" aborted`));
      };

      const cleanup = () => {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
      };

      if (signal) signal.addEventListener('abort', onAbort, { once: true });

      this.pending.set(id, {
        toolName,
        resolve: resolvePromise,
        reject: rejectPromise,
        cleanup,
      });

      try {
        this._send({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        this.pending.delete(id);
        cleanup();
        rejectPromise(err);
      }
    });
  }

  async ensureReady(opts) {
    const signal = opts?.signal;
    const timeout = opts?.timeout;
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = (async () => {
      await this._request(`mcp.${this.alias}`, 'initialize', {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'agent-maxicodemode', version: '0.3.0' },
      }, { signal, timeout });
      this._send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    })();
    try {
      await this.readyPromise;
    } catch (err) {
      this.readyPromise = null;
      throw err;
    }
  }

  async listTools(opts = {}) {
    await this.ensureReady(opts);
    const items = [];
    let cursor;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const res = await this._request(
        `mcp.${this.alias}`,
        'tools/list',
        cursor ? { cursor } : {},
        opts,
      );
      if (Array.isArray(res?.tools)) {
        for (const t of res.tools) {
          items.push({
            name: `mcp.${this.alias}.${t.name}`,
            rawName: t.name,
            source: `mcp:${this.alias}`,
            description: typeof t.description === 'string' ? t.description.trim().slice(0, 140) : '',
            params: compactInputSchema(t.inputSchema),
            parse: 'mcp',
          });
        }
      }
      if (!res?.nextCursor) break;
      cursor = res.nextCursor;
    }
    return items;
  }

  async callTool(rawToolName, args = {}, opts = {}) {
    await this.ensureReady(opts);
    const fullName = `mcp.${this.alias}.${rawToolName}`;
    const res = await this._request(fullName, 'tools/call', {
      name: rawToolName,
      arguments: args && typeof args === 'object' ? args : {},
    }, opts);
    return unwrapMcpResult(fullName, res);
  }

  async close() {
    this.closed = true;
    this._failAll(new ToolCallError(`mcp.${this.alias}`, 'MCP client closed'));
    const child = this.child;
    this.child = null;
    this.readyPromise = null;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;

    await new Promise((resolveClose) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(termTimer);
        clearTimeout(killTimer);
        resolveClose();
      };
      child.once('exit', done);
      try {
        child.stdin?.end();
      } catch {}
      const termTimer = setTimeout(() => {
        try { child.kill('SIGTERM'); } catch {}
      }, 200);
      termTimer.unref?.();
      const killTimer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        done();
      }, 700);
      killTimer.unref?.();
    });
  }
}

export function createMcpBridge(servers = {}, opts = {}) {
  const clients = new Map();
  const configs = Object.create(null);
  for (const [alias, cfg] of Object.entries(servers)) {
    validateMcpAlias(alias);
    configs[alias] = cfg;
  }

  function getClient(alias) {
    if (!Object.prototype.hasOwnProperty.call(configs, alias)) {
      throw new ToolCallError(`mcp.${alias}`, `unknown MCP server: ${alias}`);
    }
    if (!clients.has(alias)) {
      clients.set(alias, new McpStdioClient(alias, configs[alias], opts));
    }
    return clients.get(alias);
  }

  const serverProxies = Object.create(null);
  for (const alias of Object.keys(configs)) {
    const base = Object.create(null);
    base.list = (callOpts) => getClient(alias).listTools(callOpts);
    base.call = (toolName, args = {}, callOpts) => getClient(alias).callTool(toolName, args, callOpts);
    base.close = () => (clients.has(alias) ? clients.get(alias).close() : Promise.resolve());

    serverProxies[alias] = new Proxy(Object.freeze(base), {
      get(target, prop) {
        if (typeof prop !== 'string') return undefined;
        if (prop === 'then') return undefined;
        if (Object.prototype.hasOwnProperty.call(target, prop)) return target[prop];
        if (RESERVED_ALIASES.has(prop)) return undefined;
        return (args = {}, callOpts) => getClient(alias).callTool(prop, args, callOpts);
      },
    });
  }

  const namespace = Object.freeze(serverProxies);

  async function listAll(filter) {
    const needle = filter ? String(filter).toLowerCase() : null;
    const targetAliases = Object.keys(configs).filter((alias) => {
      if (!needle) return true;
      // If filter matches a server alias directly, only spawn matching server(s);
      // otherwise query all configured servers to match by tool name/description.
      return alias.toLowerCase() === needle || `mcp.${alias}`.toLowerCase() === needle;
    });
    const aliasesToQuery = targetAliases.length > 0 ? targetAliases : Object.keys(configs);
    const results = [];
    for (const alias of aliasesToQuery) {
      const listed = await getClient(alias).listTools();
      for (const item of listed) {
        if (
          !needle
          || item.name.toLowerCase().includes(needle)
          || item.description.toLowerCase().includes(needle)
          || item.source.toLowerCase().includes(needle)
        ) {
          results.push(item);
        }
      }
    }
    return results;
  }

  async function closeAll() {
    await Promise.all([...clients.values()].map((c) => c.close()));
  }

  return {
    aliases: Object.keys(configs),
    namespace,
    getClient,
    listAll,
    closeAll,
  };
}
