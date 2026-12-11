# `bench/compare.mjs` — what actually reaches the agent's context

Raw result: [`compare-2026-12-11T21-51-14-482Z.json`](./compare-2026-12-11T21-51-14-482Z.json)

```
node bench/compare.mjs --repeat 3
```

## Machine and date

| | |
| --- | --- |
| Date | 2026-12-11T21:51:14Z |
| OS | win32 10.0.19045 (x64) |
| Node | v24.22.1 |
| CPU | Intel Core i7-7700HQ @ 2.80 GHz, 8 cores |
| RAM | 16 GiB |

## The fixed task (identical for every tool)

- upstream `catalog`: `test/fixtures/big-catalog-mcp-server.mjs 20` — a 20-tool catalog.
- upstream `mock`: `test/fixtures/mock-mcp-server.mjs` — payload source.
- 10 × `tools/call mock.echo_item({ id, padBytes: 4096 })` — ten ~4 KB payloads.
- filter: keep the rows where `row.id % 3 === 0` — 4 of 10 rows survive.

Metrics: `schemaChars` (chars of the `tools/list` wire responses the host must read first),
`resultChars` (chars of the task outcome the agent must read), `turns` (host → tool round
trips), `ms` (wall clock for the whole task).

## Results

| Tool | schemaChars | resultChars | total | turns | ms (median) |
| --- | --- | --- | --- | --- | --- |
| `direct-mcp` (no code mode) | 5 195 | 42 113 | **47 308** | **10** | 126 |
| `mcp-code-mode` | 6 053 | 804 | **6 857** | **1** | 312 |
| `context-mode` | — | — | — | — | — | 
| `elusznik` | — | — | — | — | — |

Context chars: **47 308 → 6 857, −85.5 %**. Turns: **10 → 1**.

Reproducibility over 3 runs: context metrics (`schemaChars`, `resultChars`, `turns`)
**0 % variation**; `ms` **13.3 % / 18.7 %** — inside the 15 % band for one run pair and
outside it for the other. The JSON reports both: `reproducibleContext: true`,
`reproducible: false`. Byte-counted metrics are deterministic by construction; `ms` at this
scale is dominated by one process spawn, so it is reported, not trusted.

## Where we lose — read this before quoting the 85.5 %

1. **Schema, at 20 tools, we are worse**: 6 053 chars of our own `tools/list` against 5 195
   for a 20-tool catalog. Our fixed schema does not shrink, so we only win the schema part
   once the catalog grows; at 20 tools the payload filter is doing all the work.
2. **Latency**: 312 ms against 126 ms. We pay a process spawn per program. For a single
   trivial call, code mode is slower, not faster — that has always been true and this
   benchmark shows it instead of hiding it.
3. **The baseline is not a competitor.** `direct-mcp` is a plain MCP client driven by this
   same script. This measures the *shape* of the win (payload filtered in-program instead of
   read into context), not superiority over `context-mode` or `elusznik`.

## What could not be measured

- **`context-mode`**: not installed on this machine. The harness has no runner for it yet and
  records `status: "not-run"` instead of a number. Nothing about it is claimed.
- **`elusznik`**: needs Python and Docker and its own container; it was not run on win32.
  The row says so.
- **Two-tool catalogs and 120-tool catalogs** with real schemas: only a synthetic 20-tool
  catalog is measured here, so "−88 % de esquema" is not reproven by this file.
- **Any comparison with a paid gateway or with prompt compression**: out of scope.

## Adding a competitor

Each neighbour is one entry in `NEIGHBOURS` in `bench/compare.mjs` with a `probe` (the command
that proves it is installed) and a `run()` that measures the same fixed task and returns
`{ schemaChars, resultChars, turns, ms, method }`. Until `run` exists the row stays
`not-run`, and the JSON keeps the reason.
