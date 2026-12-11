// Mock MCP stdio server for the call-cache tests (v0.11 / M5).
// Exposes one read-only tool (annotations.readOnlyHint = true) and one mutating
// tool (destructiveHint), and appends every tool/call to CACHE_MOCK_COUNT_FILE so
// a test can assert upstream call counts instead of inferring them from output.
import { appendFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const countFile = process.env.CACHE_MOCK_COUNT_FILE || '';

function count(name) {
  if (!countFile) return 0;
  appendFileSync(countFile, `${name}\n`);
  try {
    return readFileSync(countFile, 'utf8').split('\n').filter(Boolean).length;
  } catch {
    return 1;
  }
}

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
        serverInfo: { name: 'cache-mock', version: '0.0.1' },
      },
    });
    return;
  }

  if (req.method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        tools: [
          {
            name: 'read_item',
            description: 'Reads an item (declared read-only)',
            inputSchema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] },
            annotations: { readOnlyHint: true },
          },
          {
            name: 'write_item',
            description: 'Writes an item (mutating)',
            inputSchema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] },
            annotations: { readOnlyHint: false, destructiveHint: true },
          },
        ],
      },
    });
    return;
  }

  if (req.method === 'tools/call') {
    const tool = req.params?.name;
    const args = req.params?.arguments ?? {};
    const seq = count(tool);
    // `seq` is the upstream call ordinal: it changes on every real upstream call,
    // so a cache hit is provable by an unchanged seq plus an unchanged counter.
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: { content: [{ type: 'text', text: JSON.stringify({ tool, args, seq }) }] },
    });
    return;
  }
});
