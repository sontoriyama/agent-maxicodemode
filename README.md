# agent-maxicodemode

**Local Code Mode for any shell-capable AI coding agent** — zero dependencies, zero MCP server, pure Node.js (`>= 20`).

Run inline JS (`-e` / `stdin`) or reusable `.mjs` programs to batch multiple read-only CLI queries into **one tool call**, discover CLI tools progressively via `--list-tools` / declarative manifests, and return a bounded JSON summary while spilling the full payload to disk.

## Why this exists

Industry work from **Anthropic** (*Code Execution with MCP / Programmatic Tool Calling*) and **Cloudflare** (*Code Mode*) showed why direct tool-by-tool calling breaks down on multi-step agent tasks:

1. **The N+1 round-trip tax:** Calling a CLI 6–20 times in a row burns turns, latency, and repeated permission/safety checks.
2. **Context rot from intermediate payloads:** Dumping raw JSON from every call into the context window degrades reasoning and inflates token costs.

Most coding harnesses still do not ship a native Code Mode engine, or require cloud sandboxes/MCP proxies. **`agent-maxicodemode` brings the same pattern to any agent that can run `node`** (Claude Code, Command Code, Codex, Antigravity, Cursor, Aider, etc.):

| Metric (5 GitHub PRs + 1 issue) | Direct tool calls | Raw `node -e` | `agent-maxicodemode` |
| :--- | :---: | :---: | :---: |
| Tool calls / turns | 6–12 | 1 | **1** (`-e` or `stdin`, no temp file) |
| Raw JSON in context | tens of KB | unbounded | **~1.7 KB** (aggregated + bounded) |
| Overflow protection | none | none (blows up context) | **head+tail truncation + full `0600` spill** |
| Tool discovery & CLI safety | ad-hoc | manual quoting | **`--list-tools` + declarative manifest + anti-flag-injection** |

### Key properties

- **Zero dependencies:** pure Node.js ESM (`>= 20`), runs anywhere `node` is installed.
- **No temp files required:** run one-shot scripts inline (`--code` / `-e`) or over `stdin` (`-` / `--stdin`, bounded by `CODEMODE_MAX_STDIN_BYTES`, default `1 MiB`), or keep reusable `.mjs` programs on disk. Built-in `mapBounded(items, concurrency, fn)` is injected automatically with concurrency clamped to `1..16` and a shared `AbortSignal` passed as the 3rd callback argument to cancel in-flight child processes on failure.
- **Declarative CLI manifests + progressive discovery:** plug in **any** CLI (`git`, `kubectl`, `aws`, `docker`, internal CLIs) via a JSON manifest (`--manifest`) with typed parameter validation (`int`, `repo`, `safeToken`, `enum`, non-flag `string`) and inspect available tools on demand with `--list-tools [filter]` or `tools.describe()`.
- **Decoupled optional plugins:** built-in `gh` and `engram` helpers live in `src/plugins/` and can be selected (`--plugins gh`) or disabled (`--no-default-plugins`) for a pure manifest setup.
- **Bounded stdout + lossless disk spill:** full valid JSON is always written to `.agent/out/` (`0o600` permissions, unique PID+hex filename). If stdout exceeds `CODEMODE_MAX_OUTPUT_CHARS` (default `32000`), stdout is truncated head+tail as plain text so one huge response never kills your session.
- **Read-only by convention (not a sandbox):** programs run with normal host Node.js privileges (`execTool` and `execJson` are also available in inline scope). Argument and manifest validation prevent accidental flag injection, not hostile code; keep writes and external side effects outside programs in explicit, visible tool calls.
- **Inline / `stdin` ESM note:** ESM `export` snippets passed via `-e` or `stdin` run through `data:` URLs and therefore do not support relative `./` imports (use file mode `<program.mjs>` when you need local imports).

> **Important:** Add `.agent/` (or `.agent/out/`) to your project's `.gitignore` so spilled payloads are never committed accidentally.

## When to use (and when NOT to)

| Workload | Use `agent-maxicodemode`? |
| :--- | :--- |
| >= 4 homogeneous CLI/API read queries (`gh`, `git`, `kubectl`, etc.) | **Yes** — cuts turns, latency, and context bloat |
| 1–2 simple queries | **No** — direct tool call is simpler |
| Local file reads / searches / edits | **No** — use your harness's native parallel/batched file tools |
| Writes / destructive / external side effects | **No** — keep them in explicit, reviewable tool calls |

## Quick Start

Requires Node.js >= 20. Zero npm dependencies.

```bash
# Run tests (Linux, macOS, Windows cmd.exe/PowerShell)
npm test

# 1. Progressive tool discovery (compact catalog, ~100 tokens)
node src/run.mjs --list-tools
node src/run.mjs --no-default-plugins --manifest examples/codemode.tools.json --list-tools

# 2. Inline execution (zero temp files on disk)
node src/run.mjs -e "return await mapBounded(args.nums, 4, async (n) => n * 2)" '{"nums":[1,2,3,4]}'

# 3. Stdin execution (ideal for heredocs / multi-line snippets)
node src/run.mjs - '{"targets":[{"repo":"owner/repo","number":123}]}' <<'EOF'
return await mapBounded(args.targets, 4, async (t) => {
  const p = await tools.gh.prStatus(t);
  return { number: p.number, state: p.state, review: p.reviewDecision };
});
EOF

# 4. Reusable file mode
node src/run.mjs examples/pr-status.program.mjs '{"targets":[{"repo":"owner/repo","number":123}]}'
```

On Windows `cmd.exe`, use double quotes with escaped inner quotes:

```cmd
node src/run.mjs -e "return args.n * 2" "{\"n\":21}"
```

## Declarative CLI Manifests

Define any read-only CLI in a JSON file (see [`examples/codemode.tools.json`](./examples/codemode.tools.json)) and pass `--manifest <file>` (or set `CODEMODE_MANIFEST`):

```json
{
  "tools": {
    "git.status": {
      "description": "Short git status for a repository directory",
      "cmd": "git",
      "args": ["-C", "{{dir}}", "status", "--short"],
      "params": { "dir": { "type": "string", "default": "." } },
      "parse": "text"
    }
  }
}
```

Every `{{param}}` is substituted into a single `execFile` argument (never shell-interpolated) and rejects leading `-` by default to prevent flag injection. Call it in code as `await tools.git.status({ dir: '.' })` or `await tools.call('git.status', { dir: '.' })`.

### CLI Flags & Environment Variables

- `--code <js>` / `-e <js>`: execute inline async JS body (`tools`, `args`, `mapBounded`, `execTool`, `execJson` in scope).
- `-` / `--stdin`: read inline JS body or ESM `export async function run` module from `stdin`.
- `--manifest <file>` / `CODEMODE_MANIFEST`: load declarative CLI tools from JSON.
- `--plugins <csv>` / `CODEMODE_PLUGINS`: select built-in plugins (default: `gh,engram`).
- `--no-default-plugins`: disable built-in plugins (pure manifest / custom mode).
- `--list-tools [filter]`: print compact JSON catalog of registered tools and exit.
- `CODEMODE_MAX_OUTPUT_CHARS`: max stdout chars before head+tail truncation (default: `32000`).
- `CODEMODE_MAX_STDIN_BYTES`: max bytes accepted from `stdin` in `-`/`--stdin` mode (default: `1048576` = 1 MiB).
- `CODEMODE_OUT_DIR`: directory for full JSON spill files (default: `.agent/out`).

## Agent Integration

Drop [`SKILL.md`](./SKILL.md) into your agent's skills directory (or copy its rules into your `AGENTS.md`).

## Credits & Design Lineage

Inspired by code-mode designs across the agentic ecosystem:
- **dsh (`deepseek-harness`)**: single execution transport (`run_code`) + typed tool SDK + fresh worker isolation.
- **`qwen-code`**: bounded head+tail output with disk spill.
- **Anthropic & Cloudflare Code Mode**: keeping intermediate tool payloads and large tool catalogs out of the model context window.

## License

MIT © 2026 sontoriyama
