# `bench/compare.mjs` — what actually reaches the agent's context

Raw result: [`compare-2026-12-11T22-32-47-841Z.json`](./compare-2026-12-11T22-32-47-841Z.json)

```bash
node bench/compare.mjs --repeat 3

# to include the two peers:
CONTEXT_MODE_CLI=<path>/context-mode/cli.mjs \
ELUSZNIK_SERVER=<path>/elusznik/mcp_server_code_execution_mode.py \
ELUSZNIK_PYTHON=<path>/elusznik/.venv/bin/python \
node bench/compare.mjs --repeat 3
```

## Machine and date

| | |
| --- | --- |
| Date | 2026-12-11T22:32:47Z |
| OS | win32 10.0.19045 (x64) |
| Node | v24.22.1 |
| CPU | Intel Core i7-7700HQ @ 2.80 GHz, 8 cores |
| RAM | 16 GiB |
| Runtime for containers | `kiri` 0.3.2 (open-source Rust engine, Docker-compatible CLI) |
| Peer | `context-mode` 2.2.14, Elastic-2.0 |
| Peer | `elusznik/mcp-server-code-execution-mode` 1.30.0, GPL-3.0 |

## The fixed task (identical for every tool)

- ten payloads of 4 096 bytes;
- filter: keep the rows where `id % 3 === 0` — 4 of 10 rows survive;
- one row (`direct-mcp`) also lists a 20-tool catalogue, because that is what a plain MCP
  client must read before it can call anything.

Metrics: `schemaChars` (chars of the `tools/list` wire responses the host must read first),
`resultChars` (chars of the task outcome the agent must read), `turns` (host → tool round
trips), `ms` (wall clock for the whole task). Every filtered row is validated: the harness parses
the reply and refuses it unless it contains exactly the four rows (`expectFourRows`). The
`direct-mcp` baseline is the exception by design: it reads all ten payloads unfiltered, which is
what the ten turns are for.

## Results

| Row | where the payloads come from | schemaChars | resultChars | total | turns | ms |
| --- | --- | --- | --- | --- | --- | --- |
| `direct-mcp` | MCP upstream, no code mode | 5 195 | 42 113 | **47 308** | **10** | 181 |
| `mcp-code-mode` | MCP upstream, filtered in-program | 6 053 | 805 | **6 858** | **1** | 379 |
| `mcp-code-mode-in-sandbox` | produced in-program | 2 504 | 742 | **3 246** | **1** | 185 |
| `context-mode` | produced in its sandbox | 7 530 | 212 | **7 742** | **1** | 772 |
| `elusznik` | produced in a rootless container | 1 361 | 397 | **1 758** | **1** | 2 046 |

- Against a plain MCP client: **47 308 → 6 858 chars (−85.5 %)** and **10 → 1 turn**.
- Against `context-mode`, same shape of task: **3 246 vs 7 742 chars (−4 496)**, 185 ms vs 772 ms.
- Against `elusznik`, same shape of task: **3 246 vs 1 758 chars (+1 488, we lose)**, 185 ms vs 2 046 ms.

Reproducibility over 3 runs: `schemaChars` and `turns` vary **0 %**, `resultChars` at most
**0.1 %** (our envelope carries `stats.durationMs`, so its digit count can move it by a char);
`ms` varies 9 %–39 %, so the JSON reports `reproducibleContext: true` and
`reproducible: false`. The byte-counted metrics are deterministic by construction; `ms` is
dominated by process and container startup and is reported, not trusted.

## Where we lose — read this before quoting −85.5 %

1. **`elusznik` beats us on context chars, and it is not close**: 1 758 against our 3 246. One
   tool with a 1 361-char schema and a 397-char reply. It wins the schema argument outright,
   because it exposes exactly one tool and we expose two. We only win its 2 046 ms: every call
   starts a fresh rootless container.
2. **Against a plain client, at 20 tools, our schema is worse**: 6 053 chars against 5 195. Our
   schema does not shrink with the catalogue, so we only win that part once the catalogue grows;
   at 20 tools the payload filter does all the work.
3. **Our envelope costs ~530 chars of framing**: `mcp-code-mode-in-sandbox` returns 742 chars for
   the four rows where `context-mode` returns 212, because our reply carries `stats`, `logs` and
   `program`.
4. **Latency with a real upstream**: 379 ms against 181 ms for a plain client. We pay a process
   spawn plus 10 real MCP round trips; code mode is not faster for a single trivial call.
5. **`direct-mcp` is not a competitor.** It is a plain MCP client driven by this same script, so
   it measures the shape of the win, not superiority over anyone.
6. **Two peer numbers are not fully apples-to-apples**: neither `context-mode` nor `elusznik`
   fetches the payloads over the wire; both produce them inside their own sandbox. That is what
   the `mcp-code-mode-in-sandbox` row exists for — it is the only row comparable to them, and
   the only one used in the two head-to-head lines above.

## How each peer was actually run

`context-mode` (MCP server, 9 tools, `ctx_execute` with `language: "node"`):

```bash
npm install --prefix <scratch> context-mode@2.2.14 --ignore-scripts --min-release-age=0
CONTEXT_MODE_CLI=<scratch>/node_modules/context-mode/cli.mjs node bench/compare.mjs
# it needs CLAUDE_PROJECT_DIR (the harness points it at a temp dir, removed afterwards) and
# --agent claude-code; with --agent pi it refuses to run without a pi session context.
```

`elusznik` (MCP server, 1 tool, `run_python` in a rootless container):

```bash
git clone --depth 1 https://github.com/elusznik/mcp-server-code-execution-mode <scratch>/elusznik
python3 -m venv <scratch>/elusznik/.venv
<scratch>/elusznik/.venv/bin/pip install "mcp<2" "pydantic>=2.10.0,<3.0" "anyio>=4.0.0" packaging "toon-format>=0.9.0b1"
docker pull python:3.14-slim          # a Docker-compatible runtime is enough; kiri works
ELUSZNIK_SERVER=<scratch>/elusznik/mcp_server_code_execution_mode.py \
ELUSZNIK_PYTHON=<scratch>/elusznik/.venv/bin/python \
node bench/compare.mjs --repeat 3
```

Two things worth knowing about that peer, both observed here:

- its `pyproject.toml` asks for `mcp>=1.0.0`, which now resolves to a release whose module
  exposes `MCPError` while the bridge imports `McpError`: the bridge does not start until `mcp`
  is pinned below 2.0;
- at startup it scans the host's `~/.claude.json` for other MCP servers to proxy, so it reads a
  file belonging to another tool. That is its behaviour, not something this harness asks for.

## What could not be measured

- A real 120-tool catalogue with real schemas: only a synthetic 20-tool catalogue is measured,
  so "−88 % de esquema" is **not** reproven by this file.
- A 10 KB+ payload mix (the peers publish "99.4 % on rows of 10 KB or more"): this task is fixed
  at 4 KB rows, so their published figure is not comparable to anything here.
- A paid gateway or prompt-compression product: out of scope.

## Adding a competitor

Each neighbour is one entry in `NEIGHBOURS` in `bench/compare.mjs` with a `probe` (the command
that proves it is installed, or a function returning one) and a `run()` that measures the same
fixed task and returns `{ schemaChars, resultChars, turns, ms, method }`. A neighbour that is not
installed is recorded `not-run` with its reason; it never fails the run and never produces a
number.
