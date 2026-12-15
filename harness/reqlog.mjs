// Preloaded into the platform server (node --import): logs every HTTP request the server receives,
// with its source: browser (header X-Glassbox-Client set by the Playwright context) or other (curl, tools, tests).
import http from 'node:http';
import fs from 'node:fs';
const LOG = process.env.GB_REQLOG;
if (LOG) {
  const emit = http.Server.prototype.emit;
  http.Server.prototype.emit = function (ev, req, ...rest) {
    if (ev === 'request' && req && req.url) {
      try {
        fs.appendFileSync(LOG, JSON.stringify({
          t: new Date().toISOString(), m: req.method, u: req.url.slice(0, 400),
          src: req.headers['x-glassbox-client'] === 'browser-gui' ? 'browser' : 'other',
          role: req.headers['x-role'] || null, ua: String(req.headers['user-agent'] || '').slice(0, 40),
        }) + '\n');
      } catch {}
    }
    return emit.call(this, ev, req, ...rest);
  };
}
