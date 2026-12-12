# `bench/benchmark.mjs` — reproduced output

Raw output of the feature table in the README, run on the reference machine. The README quotes
these numbers; this file is what "reproduce on your machine" produces here.

## Machine and date

| | |
| --- | --- |
| Date | 2026-12-12 |
| OS | win32 10.0.19045 (x64) |
| Node | v24.22.1 |
| Package | `@sontoriyama/mcp-code-mode` 0.12.2 |
| Token method | estimated `chars / 4` (no `--provider`), exact on-the-wire KB |

## How to reproduce

```bash
node bench/benchmark.mjs --markdown
```

## Output

mcp-code-mode benchmark | Node v24.22.1 | win32/x64 | tokens: est. chars/4 | 2026-12-12

| Scenario | Direct MCP | `mcp-code-mode` | Winner |
| :--- | :---: | :---: | :--- |
| 1a. Real GitHub+FS MCP (42 tools, --catalog-limit 0) | 42 tools · ~5,618 tok (21.9 KB) | 3 tools · ~682 tok (2.7 KB) | mcp-code-mode (-88% real-schema tok, 0 upstream spawn) |
| 1b. Real GitHub+FS MCP (42 tools, default 6000) | 42 tools · ~5,618 tok (21.9 KB) | 3 tools · ~2,083 tok | mcp-code-mode (-63% real-schema tok every turn) |
| 1c. 120-tool synthetic catalog (--catalog-limit 0) | 120 tools · ~6,816 tok | 3 tools · ~682 tok | mcp-code-mode (-90% tool-schema tok, 0 upstream spawn) |
| 1d. 120-tool synthetic catalog (default 6000) | 120 tools · ~6,816 tok | 3 tools · ~2,087 tok | mcp-code-mode (-69% tool-schema tok every turn) |
| 1e. 20-tool synthetic catalog (--catalog-limit 0) | 20 tools · ~1,131 tok | 3 tools · ~682 tok | mcp-code-mode (-40% tool-schema tok; wins from ~9-10 tools) |
| 2. 10x ~4 KB MCP payloads + filter | 10 turns · 149 ms · ~10,321 tok | 1 turn · 418 ms · ~175 tok | mcp-code-mode (-98.3% payload tok, 10x fewer turns) |
| 3. 6x concurrent slow MCP ops (40 ms) | 6 turns · 396 ms · ~20 tok | 1 turn · 378 ms · ~120 tok | mcp-code-mode (parallel + 6x fewer turns) |
| 4. 10x small MCP fetch + aggregate | 10 turns · 117 ms · ~56 tok | 1 turn · 316 ms · ~125 tok | mcp-code-mode (10x fewer turns; tiny payloads) |
| 5. Single 1-step MCP call | 1 turn · 100 ms · ~6 tok | 1 turn · 288 ms · ~124 tok | Direct call (lower overhead) |

## What changed since the README numbers were written

The table in the README was written against an earlier build. Running it on 2026-12-12 gives:

| | README said | reproduces today |
| --- | --- | --- |
| static schema (`--catalog-limit 0`) | ~654 tok | **~682 tok** |
| default budget schema (42 tools) | ~2,055 tok | **~2,083 tok** |
| default budget schema (120 tools) | ~2,059 tok, -70% | **~2,087 tok, -69%** |
| 20-tool catalog saving | -42% | **-40%** |
| payload row 2 | 114 ms · ~123 tok · -98.8% | **149 ms · ~175 tok, -98.3%** |

The token block in the envelope grew after those numbers were taken (the per-run `stats.tokens` and
the session projection), which moves every `chars / 4` figure up by ~28 tokens. The percentages that
survive are -88% (42 real tools), -90% (120 tools) and -63% (42 tools at the default budget).

Wall-clock varies between runs by 9%-39% (see `compare-2026-12-11T22-32-47-841Z.json`, which reports
`reproducible: false` for exactly this reason). Treat the `ms` column as illustrative of this machine,
not as a guarantee.
