import { createServer } from 'node:http';

const notice = 'Prototype for a hackathon. Simulated data. Not a Government of Alberta service.';
createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.url === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, service: process.env.SERVICE_NAME, placeholder: true }));
  } else {
    res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Retry-After': '60' });
    res.end(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Lantern | Getting ready</title><main><p>${notice}</p><h1>Lantern is getting ready</h1><p>This demo is not available yet. Please try again later.</p></main></html>`);
  }
}).listen(Number(process.env.PORT), '0.0.0.0');
