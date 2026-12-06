// Legacy MCP stdio server with a deliberately oversized tool catalog, used to
// verify that list_tools appears only when the embedded catalog cannot fit.
import { createInterface } from 'node:readline';

const count = Number(process.argv[2] ?? 120);

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

const tools = Array.from({ length: count }, (_, i) => ({
  name: `tool_${i}`,
  description: `Synthetic tool number ${i} with a deliberately verbose description used to overflow the embedded catalog budget in tests`,
  inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
}));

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
      result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'big-catalog', version: '1.0.0' } },
    });
    return;
  }
  if (req.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: req.id, result: { tools } });
    return;
  }
  if (req.id === undefined) return;
  send({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message: `method not found: ${req.method}` } });
});
