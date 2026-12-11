// Run one code-mode program from your own Node process instead of spawning the CLI.
//
//   node examples/embed.mjs
//
// The same call with an MCP upstream configured (see docs/lib.md):
//
//   const { envelope } = await runProgram({
//     code: 'const r = await tools.mcp.gh.repo({ slug: "sontoriyama/mcp-code-mode" }); return r;',
//     config: { mcpServers: { gh: { command: 'gh', args: ['mcp-server'] } } },
//   });
import { runProgram } from '../src/lib.mjs';

const { envelope } = await runProgram({
  code: `
    const rows = [{ n: 1 }, { n: 2 }, { n: 3 }];
    console.log('summing', rows.length, 'rows');
    return rows.reduce((sum, row) => sum + row.n, 0);
  `,
});

console.log('ok:        ', envelope.ok);
console.log('result:    ', envelope.result);
console.log('logs:      ', envelope.logs);
console.log('toolCalls: ', envelope.stats.toolCalls);
console.log('durationMs:', envelope.stats.durationMs);
