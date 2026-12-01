'use strict';
// Serves the MCP server on 127.0.0.1 over Streamable HTTP: POST /mcp for requests (JSON
// responses), GET /mcp for a server-sent-events stream that carries
// notifications/tools/list_changed and prompts/list_changed. Stateless, so connectors can reconnect freely.
//
// Writes app.json ({url, token, pid}, mode 0600) so connectors can find it, and removes it
// on stop. A new random token is made on every start.
//
// Guards: loopback only, bearer token on /mcp, the Host header must be this server, and any
// request with an Origin header (a web page) is refused.

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const { DISCOVERY_FILE, writeJsonAtomic, log } = require('./paths');
const { identify } = require('./activity');

const HOST = '127.0.0.1';
const MAX_BODY_BYTES = 1024 * 1024;
const KEEPALIVE_MS = 15000;

function sameSecret(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function send(res, status, body, headers = {}) {
  const text = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { 'Cache-Control': 'no-store', ...(text ? { 'Content-Type': 'application/json' } : {}), ...headers });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
    });
    req.on('end', () => resolve(size > MAX_BODY_BYTES ? null : Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// mcp: from createMcp(); toggles: ToggleWatcher; onClients(n): called when the number of
// connected notification streams changes (the window shows it).
function startServer({ mcp, toggles, port = 8795, onClients = () => {} }) {
  const token = crypto.randomBytes(32).toString('hex');
  const streams = new Set();
  let allowedHosts = new Set();

  const broadcast = (message) => {
    const event = `event: message\ndata: ${JSON.stringify(message)}\n\n`;
    for (const res of streams) res.write(event);
  };
  // A tool switch changes the tool list, and may change which prompts are listed.
  const { promptKey } = require('./prompts');
  let lastPrompts = promptKey(toggles.enabled);
  const onToggle = (enabled) => {
    broadcast({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
    const key = promptKey(enabled);
    if (key !== lastPrompts) {
      lastPrompts = key;
      broadcast({ jsonrpc: '2.0', method: 'notifications/prompts/list_changed' });
    }
  };
  toggles.on('change', onToggle);

  async function handle(req, res) {
    if (!allowedHosts.has(String(req.headers.host || '').toLowerCase())) return send(res, 403, { error: 'Host not allowed' });
    if (req.headers.origin !== undefined) return send(res, 403, { error: 'Requests from web pages are not allowed' });
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname === '/health' && req.method === 'GET') return send(res, 200, { ok: true, name: 'taskpad' });
    if (pathname !== '/mcp') return send(res, 404, { error: 'Not found. The MCP endpoint is /mcp.' });
    const auth = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''));
    if (!auth || !sameSecret(auth[1].trim(), token)) return send(res, 401, { error: 'Unauthorized' }, { 'WWW-Authenticate': 'Bearer' });

    if (req.method === 'GET') {
      if (!/text\/event-stream/i.test(String(req.headers.accept || ''))) return send(res, 406, { error: 'GET /mcp needs Accept: text/event-stream' });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(': connected\n\n');
      streams.add(res);
      onClients(streams.size);
      req.on('close', () => {
        streams.delete(res);
        onClients(streams.size);
      });
      return undefined;
    }
    if (req.method !== 'POST') return send(res, 405, { error: 'Use POST, or GET for the notification stream' }, { Allow: 'GET, POST' });
    if (!/application\/json/i.test(String(req.headers['content-type'] || ''))) return send(res, 415, { error: 'Content-Type must be application/json' });
    const text = await readBody(req);
    if (text === null) return send(res, 413, { error: 'Request too large' });
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    }
    if (Array.isArray(msg)) return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Batches are not supported' } });
    const response = await mcp.handleMessage(msg, identify(req.headers));
    return response ? send(res, 200, response) : send(res, 202);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      log(`HTTP request failed: ${err && err.message}`);
      if (!res.headersSent) send(res, 500, { error: 'Internal error' });
      else res.end();
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', (err) => reject(err.code === 'EADDRINUSE' ? new Error(`port ${port} is in use (set TASKPAD_PORT, or 0 for any free port)`) : err));
    server.listen(port, HOST, () => {
      const actual = server.address().port;
      const url = `http://${HOST}:${actual}/mcp`;
      allowedHosts = new Set([`${HOST}:${actual}`, `localhost:${actual}`]);
      writeJsonAtomic(DISCOVERY_FILE, { url, port: actual, token, pid: process.pid });
      const keepalive = setInterval(() => {
        for (const res of streams) res.write(': ping\n\n');
      }, KEEPALIVE_MS);
      keepalive.unref();
      log(`MCP server at ${url} (connection details in ${DISCOVERY_FILE})`);

      const stop = () => {
        clearInterval(keepalive);
        toggles.off('change', onToggle);
        for (const res of streams) res.end();
        server.close();
        try {
          if (JSON.parse(fs.readFileSync(DISCOVERY_FILE, 'utf8')).pid === process.pid) fs.rmSync(DISCOVERY_FILE);
        } catch {
          // already gone, or another instance owns it
        }
      };
      resolve({ url, port: actual, stop, clients: () => streams.size });
    });
  });
}

module.exports = { startServer };
