// The board's own local server: the start screen, a project's room and the owner's API. This machine only.
//   node server.mjs      → http://127.0.0.1:8900      (BRAIN_PORT picks another port)
// open.mjs starts it in the background and opens the page.
import http from 'node:http';
import { route } from './brain-http.mjs';

const PORT = Number(process.env.BRAIN_PORT || 8900);
const send = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(body));
};

const server = http.createServer((req, res) => {
  // on every answer, refusals included
  res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  const port = server.address().port;
  // it answers under its own local address only, so a page elsewhere cannot reach it through a made-up host name
  if (![`localhost:${port}`, `127.0.0.1:${port}`].includes(req.headers.host)) return send(res, 403, { error: 'host' });
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { return send(res, 400, { error: 'url' }); }
  route(req, res, url, send);
});
server.listen(PORT, '127.0.0.1', () => console.log(`collective brain on http://127.0.0.1:${server.address().port}`));
