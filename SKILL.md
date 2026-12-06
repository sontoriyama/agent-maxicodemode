---
name: agent-maxicodemode
description: Batch 4+ homogeneous read-only MCP or CLI queries into one tool call via inline/stdin/file JS execution with lazy stdio MCP bridge, progressive tool discovery, bounded output, and disk spill.
---

# Agent MaxiCodeMode

Use local Code Mode when a task needs **>= 4 read-only MCP or CLI calls** (or multi-step chaining/filtering/pagination) and you want a compact summary without flooding the context window.

## When to use

- **Use `agent-maxicodemode`** for:
  - Multi-step MCP workflows (`--mcp-config .mcp.json` or `--mcp "alias=cmd args"`) where you need to chain calls, filter/paginate in RAM, or fan out concurrently with `mapBounded`.
  - >= 4 homogeneous CLI read queries (`--manifest` or built-in `gh`/`engram` plugins).
  - Filtering a previous large spill from `.agent/out/` via `spill.read()` without re-running tools.
- **Do NOT use it** for:
  - Single 1-step queries (direct tool call has lower overhead).
  - Local file reads, searches, or edits when your harness already provides fast native parallel file tools.
  - Irreversible writes or external side effects (comments, pushes, merges, deletes) — keep those in explicit, visible tool calls.

## Usage

```bash
# 1. Progressive discovery (compacted MCP + CLI schemas)
node src/run.mjs --no-default-plugins --mcp-config .mcp.json --list-tools [filter]

# 2. Inline MCP batching (no temp file)
node src/run.mjs --no-default-plugins --mcp-config .mcp.json -e '
  return await mapBounded(args.ids, 4, (id, _i, signal) => tools.mcp.server.tool({ id }, { signal }));
' '{"ids":[1,2,3,4]}'

# 3. Follow-up filter on the latest spilled output in .agent/out/
node src/run.mjs -e 'return spill.read().result.slice(0, 10);'
```

## Rules

1. Prefer `-e` / `stdin` (`-`) for one-off batches so you do not leave temp `.mjs` files on disk.
2. Always pass `{ signal }` from `mapBounded(items, concurrency, (item, idx, signal) => ...)` to `tools.mcp.*` / `tools.*` so failures cancel in-flight work immediately.
3. Return compact summaries (counts, statuses, short excerpts), never raw unedited payloads.
4. `run.mjs` is an output-bounding runner, not a security sandbox; keep programs strictly read-only.
5. Ensure `.agent/out/` is in `.gitignore`.
