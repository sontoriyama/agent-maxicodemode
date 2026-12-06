---
name: agent-maxicodemode-pig
description: Batch many read-only MCP/CLI queries into one turn on PiG. Trigger: 4+ homogeneous reads (PRs, issues, memory, files), fan-out with a concurrency cap, or filtering a huge payload before it reaches the model. Use PiG's native codemode tool, not the Node runner; the runner is a fallback for five listed cases.
---

# Code mode on PiG

PiG has code mode built in: the `codemode` tool runs JavaScript in QuickJS/WASM inside the `pig`
process. No Node.js, no sidecar, no `mcp-config`. Use it.

## Do this

1. **One script instead of N tool calls.** Everything the session can call is on `tools`:
   `tools.bash({ command })`, `tools.read({ path })`, `tools.edit({...})`,
   `tools.mcp__<server>__<tool>({...})` (double underscore).
2. **Fan out with `Promise.allSettled([...])`.** There is no `mapBounded` here. Do it only for
   read-only calls; writes and anything with an external effect stay in their own visible tool call.
3. **Return a summary, never a payload.** Counts, statuses, short excerpts. The model sees the
   script's output, not the tool results.
4. **Cap the output** when it can be large, on the first line of the script:
   `// @options: {"max_output_tokens": 2000, "timeout_ms": 60000}`. The full text goes to a temp
   file whose path the result names; re-filter it later with `tools.read({ path })`.
5. **Find tools you were not given:** `searchTools(query)`, `describeTool(name)`, `ALL_TOOLS`.
   Do not guess names; a wrong member throws with close matches.
6. **Keep state between scripts** with `store(key, value)` / `load(key)` — IDs, cursors, summaries.
   Never store image data.
7. **Docs in the repo:** `pig docs path` → `codemode.md`.

## Do not

- Do not install or invoke the Node runner (`node .../agent-maxicodemode/src/run.mjs`) by habit.
  It exists for harnesses without native code mode.
- Do not use the script for 1–2 queries; a direct tool call is clearer and cheaper.
- Do not use it for writes, pushes, comments or deletes. The script is sandboxed, but `tools.bash`
  runs on the host with your privileges.
- Do not print raw JSON at volume; the point is to filter it here, not in the context window.

## The only cases where the Node runner is still right

`node <repo>/src/run.mjs` — for PiG sessions, only when:

1. the program needs Node APIs (`fs`, `net`, `crypto`, `timers`, `node_modules`);
2. you need a declarative `--manifest` with typed validation instead of a shell command string;
3. the spill must live at a stable path inside the repo (`.agent/out/`) instead of a temp file;
4. the same `.mjs` program must run unchanged in Claude Code, Codex or Command Code;
5. you need `--list-tools` as a committed, diffable catalog.

Full comparison and verification recipe: `docs/pig.md` in that repository.
