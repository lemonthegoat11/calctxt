// Server for local testing AND for hosts like Render/Railway: `npm start`
// Serves index.html and runs the /api/*.js handlers (same files Vercel uses).
// Uses Upstash Redis if UPSTASH_REDIS_REST_URL / _TOKEN are set, otherwise memory.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';

const PORT = process.env.PORT || 3000;
const MAX_BODY = 5 * 1024 * 1024;

const sendJson = (res, code, obj) => {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(obj));
};

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  // /api/<name> runs api/<name>.js. Any file there works automatically (files starting with "_" are helpers).
  const m = url.pathname.match(/^\/api\/([a-z]+)$/);
  if (url.pathname.startsWith('/api/')) {
    const file = m && new URL(`./api/${m[1]}.js`, import.meta.url);
    if (!file || !existsSync(file)) {
      return sendJson(res, 404, { error: `This server is missing ${url.pathname.slice(1)}.js. Upload the newest files to GitHub and redeploy.` });
    }
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > MAX_BODY) return sendJson(res, 413, { error: 'Too large' });
    }
    req.query = Object.fromEntries(url.searchParams);
    try { req.body = raw ? JSON.parse(raw) : {}; } catch { req.body = {}; }
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (o) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
    try {
      const { default: handler } = await import(file.href);
      return await handler(req, res);
    } catch (e) {
      // e.g. a helper file (api/_something.js) wasn't uploaded
      console.error(e);
      if (!res.headersSent) return sendJson(res, 500, { error: `Server error: ${e.message}` });
      return;
    }
  }

  // /channels/<server>/<channel> links are handled by the page itself.
  if (url.pathname === '/' || url.pathname === '/index.html' || url.pathname.startsWith('/channels/')) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.end(await readFile(new URL('./index.html', import.meta.url)));
  }
  res.statusCode = 404;
  res.end('Not found');
}).listen(PORT, () => console.log(`Running at http://localhost:${PORT}`));
