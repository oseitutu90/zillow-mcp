// Stateless Streamable-HTTP MCP server. POST /mcp for JSON-RPC, GET /healthz for probes.
// `node src/server.js --stdio` runs it over stdio instead (for local use without the cluster).
import http from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { registerTools } from './tools.js';
import { loadDataset } from './data.js';

const PORT = Number(process.env.PORT || 8080);

export function buildServer() {
  const server = new McpServer({ name: 'zillow-mcp', version: '0.1.0' });
  registerTools(server);
  return server;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 1_000_000) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const sendJson = (res, status, obj) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(obj));
};

export function createHttpServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/healthz') return sendJson(res, 200, { ok: true });

    if (url.pathname !== '/mcp') return sendJson(res, 404, { error: 'not found' });
    if (req.method !== 'POST') {
      // Stateless server: no SSE stream or session to GET/DELETE.
      return sendJson(res, 405, { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
    }
    try {
      const body = JSON.parse(await readBody(req));
      const server = buildServer();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => { transport.close(); server.close(); });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (e) {
      console.error('request failed:', e);
      if (!res.headersSent) sendJson(res, 400, { jsonrpc: '2.0', error: { code: -32700, message: String(e.message || e) }, id: null });
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv.includes('--stdio')) {
    await buildServer().connect(new StdioServerTransport());
  } else {
    createHttpServer().listen(PORT, () => console.log(`zillow-mcp listening on :${PORT} (POST /mcp)`));
    // Warm the most-used dataset so the first call is fast.
    loadDataset('zhvi', 'metro').then(() => console.log('zhvi metro cache warm'), (e) => console.error('warmup failed:', e.message));
    process.on('SIGTERM', () => process.exit(0));
  }
}
