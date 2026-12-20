// An intentionally broken, dependency-free development fixture. Never treat it as product code.
import http from 'node:http';
const html = `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>QA fixture</title>
<body><h1>Notes</h1><label for="note">Note</label><input id="note"><span id="save">Save</span><p id="saved"></p>
<script>document.querySelector('#save').onclick = () => { document.querySelector('#saved').textContent = document.querySelector('#note').value; };</script></body></html>`;
const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(html); });
server.listen(Number(process.env.PORT || 47173), '127.0.0.1');
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
