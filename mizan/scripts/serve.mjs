#!/usr/bin/env node
// Tiny zero-dependency static server for development and e2e tests.
// Usage: node scripts/serve.mjs [port]   -> http://localhost:5173/dev.html (modules) or /index.html (built)
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { dirname, resolve, extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.argv[2] || process.env.PORT || 5173);
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.md': 'text/plain; charset=utf-8',
};

export function startServer(port = PORT) {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      let path = decodeURIComponent(url.pathname);
      if (path.endsWith('/')) path += 'index.html';
      const abs = resolve(join(ROOT, path));
      if (abs !== ROOT && !abs.startsWith(ROOT + sep)) { res.writeHead(403).end('Forbidden'); return; }
      const st = await stat(abs).catch(() => null);
      if (!st || !st.isFile()) { res.writeHead(404).end('Not found'); return; }
      const body = await readFile(abs);
      res.writeHead(200, { 'Content-Type': TYPES[extname(abs)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(body);
    } catch (e) {
      res.writeHead(500).end(String(e));
    }
  });
  return new Promise((ok) => server.listen(port, () => ok(server)));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startServer().then(() => console.log(`Serving ${ROOT} at http://localhost:${PORT}/ (dev: /dev.html, built: /index.html)`));
}
