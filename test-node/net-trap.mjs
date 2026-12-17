// Trap proxy for `npm run test:offline`. test-node/offline.mjs points HTTP_PROXY, HTTPS_PROXY and
// ALL_PROXY of every child at it. A child that honors those variables (curl, git, most Rust and
// Go HTTP clients, including foundry's) sends its outside request here instead of to the network.
// The trap records the target in the shared log and answers 403; it never forwards anything.
import http from 'node:http';
import { appendFileSync } from 'node:fs';

export async function startTrap(logPath) {
  const record = (what) => {
    process.stderr.write(`[net-guard] BLOCKED outside connection via proxy: ${what}\n`);
    appendFileSync(logPath, `proxy: ${what}\n`);
  };
  const server = http.createServer((req, res) => {
    record(`${req.method} ${req.url}`);
    res.writeHead(403, { 'content-type': 'text/plain', connection: 'close' });
    res.end('net-guard trap proxy: outside connections are refused in test:offline\n');
  });
  server.on('connect', (req, socket) => {
    record(`CONNECT ${req.url}`);
    socket.on('error', () => {});
    socket.end('HTTP/1.1 403 Forbidden\r\nconnection: close\r\n\r\n');
  });
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, close: () => new Promise((res) => server.close(res)) };
}

// Environment that routes proxy-aware children to the trap and keeps loopback direct.
export function trapEnv(url) {
  const noProxy = 'localhost,127.0.0.1,::1';
  return {
    HTTP_PROXY: url,
    HTTPS_PROXY: url,
    ALL_PROXY: url,
    http_proxy: url,
    https_proxy: url,
    all_proxy: url,
    NO_PROXY: noProxy,
    no_proxy: noProxy,
  };
}
