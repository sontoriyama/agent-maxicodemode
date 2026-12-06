#!/usr/bin/env node
// Reproducible, honest benchmark comparing direct tool-by-tool calls vs agent-maxicodemode
// against the local pure-Node mock MCP server (zero network flakiness, zero external deps).
// Includes 2 multi-step scenarios where Code Mode wins and 1 single-step scenario where direct wins.
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createMcpBridge } from '../src/mcp-client.mjs';

const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const RUNNER = resolve(HERE, '../src/run.mjs');
const MOCK_SERVER = resolve(HERE, '../test/fixtures/mock-mcp-server.mjs');
const estTokens = (chars) => Math.ceil(chars / 4);

async function runRunner(args, outDir) {
  const t0 = performance.now();
  const { stdout } = await execFileAsync(process.execPath, [RUNNER, ...args], {
    env: { ...process.env, CODEMODE_OUT_DIR: outDir },
  });
  return { ms: Math.round(performance.now() - t0), chars: stdout.length, stdout };
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'maxicodemode-bench-'));
  const outDir = join(dir, 'out');
  const mcpConfigPath = join(dir, 'mcp.json');
  writeFileSync(
    mcpConfigPath,
    JSON.stringify({ mcpServers: { mock: { command: process.execPath, args: [MOCK_SERVER] } } }),
    'utf8',
  );

  try {
    // Scenario 1: 10 sequential small MCP calls + filter/aggregate
    const bridge1 = createMcpBridge({ mock: { command: process.execPath, args: [MOCK_SERVER] } });
    const t1Direct = performance.now();
    let directChars1 = 0;
    for (let id = 1; id <= 10; id++) {
      const r = await bridge1.namespace.mock.echo_item({ id, tag: id % 2 === 0 ? 'b' : 'a' });
      directChars1 += JSON.stringify(r).length;
    }
    const directMs1 = Math.round(performance.now() - t1Direct);
    await bridge1.closeAll();

    const cm1 = await runRunner([
      '--no-default-plugins', '--mcp-config', mcpConfigPath,
      '-e', 'const rows = await mapBounded(args.ids, 4, (id, _i, signal) => tools.mcp.mock.echo_item({ id, tag: id % 2 === 0 ? "b" : "a" }, { signal })); return { total: rows.length, bCount: rows.filter((r) => r.tag === "b").length };',
      JSON.stringify({ ids: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] }),
    ], outDir);

    // Scenario 2: 10 realistic ~4 KB MCP payloads (e.g. GitHub issues/PRs) + filter/project
    const bridgeLarge = createMcpBridge({ mock: { command: process.execPath, args: [MOCK_SERVER] } });
    const tLargeDirect = performance.now();
    let directCharsLarge = 0;
    for (let id = 1; id <= 10; id++) {
      const r = await bridgeLarge.namespace.mock.echo_item({
        id,
        tag: id % 2 === 0 ? 'b' : 'a',
        padBytes: 4096,
      });
      directCharsLarge += JSON.stringify(r).length;
    }
    const directMsLarge = Math.round(performance.now() - tLargeDirect);
    await bridgeLarge.closeAll();

    const cmLarge = await runRunner([
      '--no-default-plugins', '--mcp-config', mcpConfigPath,
      '-e', 'const rows = await mapBounded(args.ids, 4, (id, _i, signal) => tools.mcp.mock.echo_item({ id, tag: id % 2 === 0 ? "b" : "a", padBytes: 4096 }, { signal })); return rows.filter((r) => r.tag === "b").map(({ echoed, tag }) => ({ id: echoed, tag }));',
      JSON.stringify({ ids: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] }),
    ], outDir);

    // Scenario 3: Fan-out 6 concurrent slow ops (40ms each)
    const bridge2 = createMcpBridge({ mock: { command: process.execPath, args: [MOCK_SERVER] } });
    const t2Direct = performance.now();
    let directChars2 = 0;
    for (let i = 0; i < 6; i++) {
      const r = await bridge2.namespace.mock.slow_op({ ms: 40 });
      directChars2 += JSON.stringify(r).length;
    }
    const directMs2 = Math.round(performance.now() - t2Direct);
    await bridge2.closeAll();

    const cm2 = await runRunner([
      '--no-default-plugins', '--mcp-config', mcpConfigPath,
      '-e', 'const rows = await mapBounded(args.n, 6, (ms, _i, signal) => tools.mcp.mock.slow_op({ ms }, { signal })); return { done: rows.length };',
      JSON.stringify({ n: [40, 40, 40, 40, 40, 40] }),
    ], outDir);

    // Scenario 4: Single simple 1-step call (honest case where direct wins)
    const bridge3 = createMcpBridge({ mock: { command: process.execPath, args: [MOCK_SERVER] } });
    const t3Direct = performance.now();
    const r3 = await bridge3.namespace.mock.echo_item({ id: 1, tag: 'a' });
    const directMs3 = Math.round(performance.now() - t3Direct);
    const directChars3 = JSON.stringify(r3).length;
    await bridge3.closeAll();

    const cm3 = await runRunner([
      '--no-default-plugins', '--mcp-config', mcpConfigPath,
      '-e', 'return await tools.mcp.mock.echo_item({ id: 1, tag: "a" });',
    ], outDir);

    const rows = [
      {
        scenario: '1. 10x small MCP fetch + aggregate',
        direct: `10 turns | ${directMs1}ms | ~${estTokens(directChars1)} tok`,
        codemode: `1 turn | ${cm1.ms}ms | ~${estTokens(cm1.chars)} tok`,
        winner: 'agent-maxicodemode (10x fewer turns; tiny payloads)',
      },
      {
        scenario: '2. 10x ~4 KB synthetic MCP payloads + filter',
        direct: `10 turns | ${directMsLarge}ms | ~${estTokens(directCharsLarge)} tok`,
        codemode: `1 turn | ${cmLarge.ms}ms | ~${estTokens(cmLarge.chars)} tok`,
        winner: `agent-maxicodemode (~${Math.round(directCharsLarge / cmLarge.chars)}x fewer payload tok)`,
      },
      {
        scenario: '3. 6x concurrent slow MCP ops (40ms)',
        direct: `6 turns | ${directMs2}ms | ~${estTokens(directChars2)} tok`,
        codemode: `1 turn | ${cm2.ms}ms | ~${estTokens(cm2.chars)} tok`,
        winner: 'agent-maxicodemode (parallel + 6x fewer turns)',
      },
      {
        scenario: '4. Single 1-step MCP call',
        direct: `1 turn | ${directMs3}ms | ~${estTokens(directChars3)} tok`,
        codemode: `1 turn | ${cm3.ms}ms | ~${estTokens(cm3.chars)} tok`,
        winner: 'Direct call (lower overhead)',
      },
    ];

    console.log(
      `agent-maxicodemode benchmark | Node ${process.version} | ${process.platform}/${process.arch} | ${new Date().toISOString().slice(0, 10)}`,
    );
    console.table(rows);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
