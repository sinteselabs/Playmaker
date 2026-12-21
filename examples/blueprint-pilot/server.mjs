import http from 'node:http';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

// Standalone runtime fixture. No external services or production dependencies.
export function createServer({ products = JSON.parse(fs.readFileSync(new URL('./products.json', import.meta.url))), fail = false } = {}) {
  return http.createServer((req, res) => {
    const route = new URL(req.url, 'http://localhost').pathname;
    if (route === '/saude') { res.setHeader('Content-Type', 'application/json'); res.end('{"ok":true}'); }
    else if (route === '/produtos') {
      res.setHeader('Content-Type', 'application/json');
      if (fail) { res.writeHead(503); res.end('{"error":"temporarily unavailable"}'); }
      else res.end(JSON.stringify(products.filter((p) => p.aVenda === true)));
    } else if (route === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(fs.readFileSync(new URL('./catalog.html', import.meta.url)));
    } else { res.writeHead(404); res.end('Not found'); }
  });
}
if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const server = createServer({ fail: process.env.PILOT_FAIL === '1' });
  server.listen(Number(process.env.PORT || 4173), '127.0.0.1', () => console.log(`Pilot: http://127.0.0.1:${server.address().port}`));
}
