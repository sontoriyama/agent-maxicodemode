// Pure-Node mock MCP stdio server for integration testing.
// Deliberately emits non-JSON garbage on stdout at startup to test dirty-stdout resilience.
import { appendFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

if (process.argv[2]) {
  writeFileSync(process.argv[2], String(process.pid));
}
const cancelLog = process.argv[3];

process.stdout.write('MOCK-MCP-BANNER: non-json startup noise should be ignored\n');

const inFlight = new Map();

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }

  if (req.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'mock-mcp', version: '0.0.1' },
      },
    });
    return;
  }

  if (req.method === 'notifications/initialized') {
    return;
  }

  if (req.method === 'notifications/cancelled') {
    const cancelId = req.params?.requestId;
    if (cancelLog) appendFileSync(cancelLog, `${cancelId} ${req.params?.reason ?? ''}\n`);
    const timer = inFlight.get(cancelId);
    if (timer) {
      clearTimeout(timer);
      inFlight.delete(cancelId);
    }
    return;
  }

  if (req.method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        tools: [
          {
            name: 'echo_item',
            description: 'Echoes an item payload as JSON',
            inputSchema: {
              type: 'object',
              properties: {
                id: { type: 'integer', description: 'Numeric identifier' },
                tag: { type: 'string', enum: ['a', 'b', 'c'] },
                padBytes: { type: 'integer', description: 'Optional body padding size in bytes' },
              },
              required: ['id'],
            },
          },
          {
            name: 'slow_op',
            description: 'Waits ms milliseconds before replying',
            inputSchema: {
              type: 'object',
              properties: { ms: { type: 'integer', default: 50 } },
            },
          },
          {
            name: 'fail_op',
            description: 'Returns an MCP tool error',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      },
    });
    return;
  }

  if (req.method === 'tools/call') {
    const { name, arguments: args = {} } = req.params ?? {};
    if (name === 'echo_item') {
      // Emit a server-initiated ping with colliding ID before replying to verify bidirectional JSON-RPC safety
      send({ jsonrpc: '2.0', id: req.id, method: 'ping' });
      const payload = { echoed: args.id, tag: args.tag ?? 'a' };
      const padBytes = Number(args.padBytes ?? 0);
      if (Number.isFinite(padBytes) && padBytes > 0) {
        payload.body = 'x'.repeat(Math.min(padBytes, 65536));
      }
      send({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
        },
      });
      return;
    }
    if (name === 'slow_op') {
      const ms = Number(args.ms ?? 50);
      const timer = setTimeout(() => {
        inFlight.delete(req.id);
        send({
          jsonrpc: '2.0',
          id: req.id,
          result: { content: [{ type: 'text', text: JSON.stringify({ waited: ms }) }] },
        });
      }, ms);
      inFlight.set(req.id, timer);
      return;
    }
    if (name === 'fail_op') {
      send({
        jsonrpc: '2.0',
        id: req.id,
        result: { isError: true, content: [{ type: 'text', text: 'boom from mock mcp' }] },
      });
      return;
    }
    send({
      jsonrpc: '2.0',
      id: req.id,
      error: { code: -32601, message: `unknown tool: ${name}` },
    });
    return;
  }

  // Legacy-only server: unknown methods (e.g. server/discover) must fail fast
  // so a dual-era client can fall back to the initialize handshake.
  if (req.id === undefined) return;
  send({
    jsonrpc: '2.0',
    id: req.id,
    error: { code: -32601, message: `method not found: ${req.method}` },
  });
});
