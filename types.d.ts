// Hand-written types for mcp-code-mode/lib — no build step, no code generation.
// See docs/lib.md for what is stable.

/** Transport config for one MCP upstream, exactly as `--mcp-config` takes it. */
export interface McpServerConfig {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
}

export interface RunProgramConfig {
  /** Path to an mcp.json-style config; merged before `mcpServers`. */
  mcpConfigPath?: string;
  /** Inline upstreams, keyed by alias (what `--mcp "alias=cmd"` produces). */
  mcpServers?: Record<string, McpServerConfig>;
  /** Built-in plugin names, e.g. `['gh', 'engram']` (equivalent to `--plugins`). */
  plugins?: string[];
  /** Programmatic tool manifest (equivalent to `--manifest`). */
  manifestPath?: string;
  /** Allow-list; `null`/absent allows everything, `[]` allows nothing (`--allow-tools`). */
  allowTools?: string[] | null;
  /** Wall-clock budget for the whole program. Default 120000. */
  timeoutMs?: number;
  /** Envelope size budget in characters before spilling (`CODEMODE_MAX_CHARS`). */
  maxChars?: number;
  /** Spill directory; defaults to the same resolution the CLI uses. */
  outDir?: string;
  /** Alias of `outDir` kept for CLI parity (`--spill-dir`). */
  spillDir?: string;
  /** Always write the full output to a spill file (`--always-spill`). */
  alwaysSpill?: boolean;
  /** Include stack traces in the envelope error (`--include-stack`). */
  includeStack?: boolean;
  /** Program label in the envelope; defaults to `inline` or the file's basename. */
  label?: string;
  /** Cancels the run; the envelope reports `cancelled: true`. */
  signal?: AbortSignal;
  /** Read-only tool-result cache directory (`--cache`). */
  cacheDir?: string;
  /** Cache entry TTL in milliseconds (`--cache-ttl`, in seconds, times 1000). */
  cacheTtlMs?: number;
  /** Bypass the cache entirely (`--no-cache`). */
  noCache?: boolean;
}

export interface CacheStats {
  hits: number;
  misses: number;
}

export interface EnvelopeContextStats {
  /** UTF-16 code units of upstream tool payloads read during the run (measured). */
  upstreamChars: number;
  /** UTF-16 code units of the envelope actually produced (measured). */
  returnedChars: number;
  /** `max` when `returnedChars` is the stdout cap, so `avoidedChars` is a lower bound. */
  returnedCharsBound?: 'max';
  /** `max(0, upstreamChars - returnedChars)` (measured). */
  avoidedChars: number;
}

export interface EnvelopeTokenStats {
  /** `round(avoidedChars / charsPerToken)`; a declared heuristic, never a measured token count. */
  estimate: number;
  charsPerToken: number;
  /** The conversion rule, e.g. `chars/4`. */
  method: string;
  /** Present when the estimate is derived from a capped stdout, so the real saving is larger. */
  bound?: 'min';
}

export interface EnvelopeStats {
  toolCalls: number;
  turnsSaved: number;
  durationMs: number;
  /** Present only when a call cache is configured. */
  cache?: CacheStats;
  /** Measured context reduction; present when upstream payloads were read. */
  context?: EnvelopeContextStats;
  /** Declared estimate derived from `context.avoidedChars`; never a raw token count. */
  tokens?: EnvelopeTokenStats;
  /** Cross-run session stats; only when the host supplied a session tracker. */
  session?: Record<string, unknown>;
}

export interface EnvelopeError {
  kind: string;
  name?: string;
  message: string;
  stack?: string;
}

export interface CodeModeEnvelope {
  ok: boolean;
  version: string;
  program: string;
  startedAt: string;
  finishedAt: string;
  logs: string[];
  result?: unknown;
  error?: EnvelopeError;
  timedOut?: boolean;
  cancelled?: boolean;
  /** Upstream aliases that could not be reached during this run. */
  unavailable?: string[];
  stats: EnvelopeStats;
  /** Present when the full output was written to disk. */
  spill?: { path: string };
  /** Present when the envelope was bounded to `maxChars`. */
  truncated?: boolean;
  /** How to page the spilled output, when truncated. */
  hint?: string;
}

export interface RunProgramOptions {
  /** Inline program source. Mutually exclusive with `file`. */
  code?: string;
  /** Program file path. Mutually exclusive with `code`. */
  file?: string;
  /** `args` visible to the program. Must be JSON-serialisable. */
  args?: Record<string, unknown>;
  config?: RunProgramConfig;
}

/**
 * Runs one code-mode program in-process and resolves with the envelope the CLI
 * would have printed. Never writes to stdout, stderr, or process state.
 *
 * Throws a `TypeError` when neither or both of `code` and `file` are given.
 */
export declare function runProgram(options: RunProgramOptions): Promise<{ envelope: CodeModeEnvelope }>;
