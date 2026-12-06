// Modern-only MCP stdio server (per-request _meta, no initialize handshake).
// A dual-era client must detect this era with server/discover instead of
// falling back to the legacy handshake.
import { createInterface } from 'node:readline';

const MODERN = '2026-07-28';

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
  if (req.id === undefined) return;

  if (req.method === 'server/discover') {
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        resultType: 'complete',
        supportedVersions: [MODERN],
        capabilities: { tools: {} },
        _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'modern-mock', version: '1.0.0' } },
        instructions: 'modern-only test server',
      },
    });
    return;
  }

  if (req.method === 'initialize') {
    send({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'initialize is not supported; use server/discover' } });
    return;
  }

  const meta = req.params?._meta;
  if (!meta || meta['io.modelcontextprotocol/protocolVersion'] !== MODERN) {
    send({
      jsonrpc: '2.0',
      id: req.id,
      error: {
        code: -32022,
        message: 'Unsupported protocol version',
        data: { supported: [MODERN], requested: meta?.['io.modelcontextprotocol/protocolVersion'] ?? null },
      },
    });
    return;
  }

  if (req.method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        resultType: 'complete',
        tools: [
          {
            name: 'modern_echo',
            description: 'Echoes a value, modern era only',
            inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
          },
        ],
      },
    });
    return;
  }

  if (req.method === 'tools/call') {
    if (req.params?.name !== 'modern_echo') {
      send({ jsonrpc: '2.0', id: req.id, error: { code: -32602, message: `Unknown tool: ${req.params?.name}` } });
      return;
    }
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        resultType: 'complete',
        content: [{ type: 'text', text: JSON.stringify({ value: req.params?.arguments?.value ?? null }) }],
      },
    });
    return;
  }

  send({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message: `method not found: ${req.method}` } });
});
