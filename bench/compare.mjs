// M9 · reproducible comparison of "what reaches the agent's context".
//
// Contract: odd/tasks/sprint-3-final.md, S1.
//
// One fixed task, executed by every tool under test with the same method:
//
//   fixed task "s3-fixed-task"
//     upstream `catalog` : test/fixtures/big-catalog-mcp-server.mjs 20  (a 20-tool catalog)
//     upstream `mock`    : test/fixtures/mock-mcp-server.mjs            (payload source)
//     10 x tools/call mock.echo_item({ id, padBytes: 4096 })           (ten ~4 KB payloads)
//     filter            : keep the rows where id % 3 === 0             (4 of 10 rows)
//
// Metrics, per tool under test:
//   schemaChars  chars of the tools/list wire responses the host must read first
//   resultChars  chars of the task outcome the agent must read
//   turns        host -> tool round trips the agent spends
//   ms           wall clock for the whole task
//
// Usage:
//   node bench/compare.mjs                 # both runs of each available tool
//   node bench/compare.mjs --repeat 3      # more runs, for the <15% variation check
//   node bench/compare.mjs --out my.json   # choose the JSON path
//
// Exit code: 0 always, unless a tool under test errored. A tool that is not
// installed is recorded as not-run with its reason; it never fails the run.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus, platform, release, totalmem } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const RUNNER = resolve(ROOT, 'src/run.mjs');
const MOCK = resolve(ROOT, 'test/fixtures/mock-mcp-server.mjs');
const CATALOG = resolve(ROOT, 'test/fixtures/big-catalog-mcp-server.mjs');

const TASK = Object.freeze({
  id: 's3-fixed-task',
  catalogTools: 20,
  payloads: 10,
  payloadBytes: 4096,
  keep: 'row.id % 3 === 0',
});

const VARIATION_LIMIT_PCT = 15;

// The program our runner executes: ten 4 KB payloads, filtered down to 4 rows.
const PROGRAM = `
const ids = Array.from({ length: ${TASK.payloads} }, (_, id) => id);
const rows = await mapBounded(ids, 4, async (id) => {
  const r = await tools.mcp.mock.echo_item({ id, padBytes: ${TASK.payloadBytes} });
  return { id, bodyChars: String(r.body ?? '').length };
});
return rows.filter((row) => ${TASK.keep});
`;

function mcpSpecs() {
  return [
    `--mcp`, `catalog=${process.execPath} "${CATALOG}" ${TASK.catalogTools}`,
    `--mcp`, `mock=${process.execPath} "${MOCK}"`,
  ];
}

// Minimal JSON-RPC over stdio: enough to measure wire characters honestly.
function rpcSession(command, args) {
  const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let buffer = '';
  let stderr = '';
  let nextId = 0;
  const waiters = new Map();
  child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      const trimmed = line.trim();
      if (!trimmed) continue;
      let message;
      try {
        message = JSON.parse(trimmed);
      } catch {
        continue; // non-JSON banner noise
      }
      // Server-initiated requests (the mock sends a colliding `ping`) also carry an id:
      // only a real response resolves the waiter.
      if (message.id === undefined) continue;
      if (message.result === undefined && message.error === undefined) continue;
      const waiter = waiters.get(message.id);
      if (!waiter) continue;
      waiters.delete(message.id);
      waiter.resolve({ message, chars: trimmed.length });
    }
  });
  return {
    request(method, params) {
      return new Promise((resolveRequest, rejectRequest) => {
        const id = ++nextId;
        const timer = setTimeout(() => {
          waiters.delete(id);
          rejectRequest(new Error(`${method} timed out after 20000 ms`));
        }, 20000);
        timer.unref?.();
        waiters.set(id, {
          resolve: (value) => { clearTimeout(timer); resolveRequest(value); },
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
    stderr: () => stderr,
    close() {
      try { child.kill(); } catch {}
    },
  };
}

async function handshake(session) {
  return session.request('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'bench-compare', version: '1.0.0' },
  });
}

// (a) Baseline: no code mode. The host reads every schema, then calls ten times.
async function runDirect() {
  const started = Date.now();
  let schemaChars = 0;
  let resultChars = 0;

  const catalog = rpcSession(process.execPath, [CATALOG, String(TASK.catalogTools)]);
  const mock = rpcSession(process.execPath, [MOCK]);
  try {
    await handshake(catalog);
    await handshake(mock);
    const listed = await catalog.request('tools/list', {});
    schemaChars += listed.chars;
    const mockList = await mock.request('tools/list', {});
    schemaChars += mockList.chars;

    for (let id = 0; id < TASK.payloads; id++) {
      const res = await mock.request('tools/call', {
        name: 'echo_item',
        arguments: { id, padBytes: TASK.payloadBytes },
      });
      // The host reads the whole response; filtering happens in the agent's head.
      resultChars += res.chars;
    }
  } finally {
    catalog.close();
    mock.close();
  }

  return {
    status: 'ok',
    method: `direct MCP: initialize + tools/list + ${TASK.payloads} x tools/call echo_item({ padBytes: ${TASK.payloadBytes} }), no filtering`,
    schemaChars,
    resultChars,
    turns: TASK.payloads,
    ms: Date.now() - started,
  };
}

// (b) This package, called the way a host calls it: over the MCP stdio server.
async function runCodemoDe() {
  const started = Date.now();
  const session = rpcSession(process.execPath, [RUNNER, '--serve-mcp', ...mcpSpecs()]);
  try {
    await handshake(session);
    const listed = await session.request('tools/list', {});
    const called = await session.request('tools/call', {
      name: 'run_code',
      arguments: { code: PROGRAM },
    });
    const envelopeText = called.message?.result?.content?.[0]?.text ?? '';
    let envelope = null;
    try {
      envelope = JSON.parse(envelopeText);
    } catch {
      envelope = null;
    }
    if (!envelope || envelope.ok !== true) {
      throw new Error(`run_code did not return ok:true (${envelope?.error?.message ?? 'unparsable'})`);
    }
    return {
      status: 'ok',
      method: `mcp-code-mode: initialize + tools/list + 1 x tools/call run_code (10 payloads, filtered in-program)`,
      schemaChars: listed.chars,
      resultChars: called.chars,
      turns: 1,
      ms: Date.now() - started,
      resultRows: Array.isArray(envelope.result) ? envelope.result.length : null,
    };
  } finally {
    session.close();
  }
}

// (c) Neighbours. Each entry names the exact command to run and how to read it.
//     A neighbour that is not installed is recorded as not-run, never faked.
const NEIGHBOURS = [
  {
    id: 'context-mode',
    note: 'npm context-mode (plugin for 11 agents); its gateway owns the payload index.',
    probe: ['context-mode', ['--version']],
    run: null,
    reason:
      'not installed on this machine. Install with `npm i -g context-mode` and add its runner below '
      + 'measuring the same fixed task; until then this row stays not-run.',
  },
  {
    id: 'elusznik',
    note: 'rootless containers; needs Python and Docker, so it runs only on Linux CI.',
    probe: null,
    run: null,
    reason: platform() === 'win32'
      ? 'requires Python + Docker; not measured on win32. Run bench/compare.mjs on the Linux CI job.'
      : 'not installed; install Python + Docker and add its runner below.',
  },
];

function notRunEntry(neighbour, reason) {
  return { id: neighbour.id, status: 'not-run', reason, note: neighbour.note };
}

async function probeNeighbour(neighbour) {
  if (!neighbour.probe) return false;
  const [command, args] = neighbour.probe;
  return new Promise((resolveProbe) => {
    let child;
    try {
      child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch {
      resolveProbe(false);
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      resolveProbe(false);
    }, 5000);
    timer.unref?.();
    child.on('error', () => { clearTimeout(timer); resolveProbe(false); });
    child.on('close', (code) => { clearTimeout(timer); resolveProbe(code === 0); });
  });
}

function variation(values) {
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (min === 0) return null;
  return Math.round(((max - min) / min) * 1000) / 10;
}

function machineInfo() {
  const cpuList = cpus();
  return {
    date: new Date().toISOString(),
    platform: platform(),
    release: release(),
    arch: process.arch,
    node: process.version,
    cpu: cpuList[0]?.model ?? 'unknown',
    cores: cpuList.length,
    totalMemGiB: Math.round((totalmem() / (1024 ** 3)) * 10) / 10,
  };
}

function parseArgs(argv) {
  const opts = { repeat: 2, out: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--repeat') {
      opts.repeat = Number(argv[++i]);
      if (!Number.isInteger(opts.repeat) || opts.repeat < 1) throw new Error('--repeat requires a positive integer');
    } else if (arg.startsWith('--repeat=')) {
      opts.repeat = Number(arg.slice('--repeat='.length));
      if (!Number.isInteger(opts.repeat) || opts.repeat < 1) throw new Error('--repeat requires a positive integer');
    } else if (arg === '--out') {
      opts.out = argv[++i];
    } else if (arg.startsWith('--out=')) {
      opts.out = arg.slice('--out='.length);
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      throw new Error(`unknown flag: ${arg}`);
    }
  }
  return opts;
}

function summarize(tool, runs) {
  const metric = (key) => runs.map((r) => r[key]);
  return {
    ...tool,
    runs,
    medians: {
      schemaChars: median(metric('schemaChars')),
      resultChars: median(metric('resultChars')),
      turns: median(metric('turns')),
      ms: median(metric('ms')),
    },
    variationPct: {
      schemaChars: variation(metric('schemaChars')),
      resultChars: variation(metric('resultChars')),
      ms: variation(metric('ms')),
    },
  };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? Math.round((sorted[middle - 1] + sorted[middle]) / 2) : sorted[middle];
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('usage: node bench/compare.mjs [--repeat <n>] [--out <file>]');
    return;
  }

  const tools = [
    {
      id: 'direct-mcp',
      run: runDirect,
    },
    {
      id: 'mcp-code-mode',
      run: runCodemoDe,
    },
  ];

  const results = [];
  for (const tool of tools) {
    const runs = [];
    for (let i = 0; i < opts.repeat; i++) {
      runs.push(await tool.run());
    }
    results.push(summarize({ id: tool.id, status: 'ok' }, runs));
    process.stderr.write(`[compare] ${tool.id}: ${runs.length} run(s) done\n`);
  }

  for (const neighbour of NEIGHBOURS) {
    const installed = await probeNeighbour(neighbour);
    if (installed && neighbour.run) {
      const runs = [];
      for (let i = 0; i < opts.repeat; i++) runs.push(await neighbour.run());
      results.push(summarize({ id: neighbour.id, status: 'ok', note: neighbour.note }, runs));
    } else {
      results.push(notRunEntry(neighbour, installed && !neighbour.run
        ? `${neighbour.id} is installed but this harness has no runner for it yet; see the reason below. ${neighbour.reason}`
        : neighbour.reason));
    }
  }

  const baseline = results.find((r) => r.id === 'direct-mcp');
  const ours = results.find((r) => r.id === 'mcp-code-mode');
  const comparison = baseline && ours
    ? {
      contextCharsDirect: baseline.medians.schemaChars + baseline.medians.resultChars,
      contextCharsCodemoDe: ours.medians.schemaChars + ours.medians.resultChars,
      reductionPct: Math.round((1 - (ours.medians.schemaChars + ours.medians.resultChars)
        / (baseline.medians.schemaChars + baseline.medians.resultChars)) * 1000) / 10,
      turnReduction: baseline.medians.turns - ours.medians.turns,
    }
    : null;

  const ok = results.filter((r) => r.status === 'ok');
  // The context metrics are byte-exact by construction; ms is dominated by process
  // spawn and stays noisy on Windows. Both are reported, neither is hidden.
  const reproducibleContext = ok.every((r) => ['schemaChars', 'resultChars']
    .every((key) => r.variationPct[key] === null || r.variationPct[key] <= VARIATION_LIMIT_PCT));
  const allReproducible = ok
    .every((r) => Object.values(r.variationPct).every((v) => v === null || v <= VARIATION_LIMIT_PCT));

  const report = {
    task: TASK,
    machine: machineInfo(),
    repeat: opts.repeat,
    variationLimitPct: VARIATION_LIMIT_PCT,
    reproducible: allReproducible,
    reproducibleContext,
    comparison,
    tools: results,
  };

  const outPath = opts.out
    ? resolve(opts.out)
    : resolve(ROOT, 'bench/results', `compare-${report.machine.date.replace(/[:.]/g, '-')}.json`);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);

  for (const tool of results) {
    if (tool.status !== 'ok') {
      console.log(`${tool.id}: not-run (${tool.reason})`);
      continue;
    }
    console.log(`${tool.id}: schema=${tool.medians.schemaChars}c result=${tool.medians.resultChars}c `
      + `total=${tool.medians.schemaChars + tool.medians.resultChars}c turns=${tool.medians.turns} `
      + `ms=${tool.medians.ms} variation=${JSON.stringify(tool.variationPct)}`);
  }
  if (comparison) {
    console.log(`context chars ${comparison.contextCharsDirect} -> ${comparison.contextCharsCodemoDe} `
      + `(${comparison.reductionPct}% less), turns -${comparison.turnReduction}`);
  }
  console.log(`reproducible within ${VARIATION_LIMIT_PCT}%: context metrics ${reproducibleContext}, all metrics ${allReproducible} (ms included)`);
  console.log(`raw JSON: ${outPath}`);
}

main().catch((e) => {
  console.error(`[compare] failed: ${e instanceof Error ? e.stack : String(e)}`);
  process.exitCode = 1;
});
