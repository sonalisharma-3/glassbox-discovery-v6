// Agent-native layer: tools for agents over the platform's own HTTP API.
// Mounted under /agent-native/ by one line in server/index.mjs. It adds routes only; it changes no existing behaviour.
//
//   GET  /agent-native/info               agent-readable guide (HTML; ?format=json for JSON)
//   GET  /agent-native/tools              tool list (JSON)
//   POST /agent-native/tools/<name>?_branch=<branch>   call a tool with a JSON body of arguments
//   POST /agent-native/mcp?_branch=<branch>            MCP (JSON-RPC 2.0): initialize, tools/list, tools/call
//
// Every call acts as the CALLER: identity headers (cookie, X-Role, X-User-Id) are forwarded unchanged to the
// platform API, so the role map, consent, audit and safety checks apply. There is no role parameter.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createClient, ToolError } from './lib/client.mjs';
import { setZone } from './lib/record.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let toolsPromise = null;

export async function loadTools() {
  if (!toolsPromise) toolsPromise = (async () => {
    const dir = path.join(HERE, 'tools');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.mjs')).sort();
    const tools = [];
    for (const f of files) {
      const mod = await import(pathToFileURL(path.join(dir, f)).href);
      for (const t of mod.default || []) tools.push(t);
    }
    tools.push(infoTool(tools));
    const seen = new Set();
    for (const t of tools) { if (seen.has(t.name)) throw new Error(`duplicate tool ${t.name}`); seen.add(t.name); }
    return tools;
  })();
  return toolsPromise;
}

function describe(t) {
  return { name: t.name, description: t.description, readOnly: t.annotations?.readOnlyHint !== false, annotations: t.annotations, inputSchema: t.inputSchema, removes_friction: t.friction || [], example: t.example || {}, safety: t.safety || null };
}

const GUIDE = {
  what: 'Agent-native tools for Healthcare InSilico. Each tool computes from the live record on YOUR branch, through the platform API, as YOUR signed-in role.',
  how_to_call: [
    'HTTP: POST /agent-native/tools/<tool name>?_branch=<your branch>  body = JSON arguments. Send the same identity headers you use for the platform (in demo mode: X-Role, X-User-Id).',
    'MCP: POST /agent-native/mcp?_branch=<your branch> with JSON-RPC 2.0 (initialize, tools/list, tools/call).',
    'Every answer carries "notes": the defaults the tool chose (which specimen, which encounter, which time), what was missing and where it looked. Read them.',
  ],
  conventions: [
    'Patients: pass an MRN (e.g. "MRN-0001") or Patient id.',
    'Times: every tool accepts tz. Default "UTC" = the clock the GUI displays in this deployment (the browser renders in its own zone). tz:"record" uses the wall clock written in the record (offsets -04:00/-05:00 vary with DST). Outputs give time (in tz), time_record_local and time_offset. "YYYY-MM-DD HH:MM" inputs are read in tz.',
    'Missing data is reported as "not recorded" / "not documented", never as normal or negative.',
    'Read-only tools never write. Write tools default to dry_run:true, echo the patient identity, need confirm:true to commit, refuse the main branch, and only create drafts/requests through the platform\'s normal write paths. No tool signs, finalizes, verifies, or decides an authorization, claim or appeal.',
  ],
};

function infoTool(all) {
  return {
    name: 'agent.info',
    description: 'Return this guide and the full tool catalogue (same content as GET /agent-native/info).',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: {} },
    example: {},
    async run() { return { ...GUIDE, tools: all.map(describe) }; },
  };
}

function html(tools) {
  const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const rows = tools.map((t) => {
    const d = describe(t);
    return `<section id="${esc(d.name)}"><h2>${esc(d.name)} <small>${d.readOnly ? 'read-only' : 'WRITES (dry-run by default)'}</small></h2>
<p>${esc(d.description)}</p>
<p><b>Removes friction:</b> ${esc(d.removes_friction.join(', ') || '-')}</p>
${d.safety ? `<p><b>Safety:</b> ${esc(d.safety)}</p>` : ''}
<details><summary>Input schema</summary><pre>${esc(JSON.stringify(d.inputSchema, null, 2))}</pre></details>
<p><b>Example:</b></p><pre>POST /agent-native/tools/${esc(d.name)}?_branch=&lt;branch&gt;
${esc(JSON.stringify(d.example, null, 2))}</pre></section>`;
  }).join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Agent-native tools</title>
<style>body{font:14px/1.45 system-ui,sans-serif;max-width:980px;margin:1rem auto;padding:0 1rem}pre{background:#f4f4f6;padding:.5rem;overflow:auto}section{border-top:1px solid #ddd;padding-top:.5rem}small{color:#666;font-weight:normal}</style></head>
<body><h1>Agent-native tools (${tools.length})</h1>
<p>${esc(GUIDE.what)}</p><h3>How to call</h3><ul>${GUIDE.how_to_call.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
<h3>Conventions</h3><ul>${GUIDE.conventions.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
<p>JSON version: <a href="/agent-native/info?format=json">/agent-native/info?format=json</a>. Index: ${tools.map((t) => `<a href="#${esc(t.name)}">${esc(t.name)}</a>`).join(' · ')}</p>
${rows}</body></html>`;
}

async function readBody(req) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 5 * 1024 * 1024) throw new ToolError(413, 'Body too large'); chunks.push(c); }
  const s = Buffer.concat(chunks).toString('utf8');
  if (!s.trim()) return {};
  try { return JSON.parse(s); } catch { throw new ToolError(400, 'Body must be JSON'); }
}

export async function callTool(name, args, { headers, branch, base, fetchImpl }) {
  const tools = await loadTools();
  const t = tools.find((x) => x.name === name);
  if (!t) throw new ToolError(404, `No tool "${name}". See /agent-native/info.`);
  const api = createClient({ headers, branch, base, fetchImpl });
  const started = Date.now();
  setZone(args?.tz);
  const result = await t.run(args || {}, { api, cache: new Map(), branch, tools });
  return { tool: name, branch, as_role: headers['x-role'] || '(session)', ms: Date.now() - started, readOnly: t.annotations?.readOnlyHint !== false, result };
}

/** Request handler for every path under /agent-native. */
export async function handle(req, res, url, { cors = {}, port } = {}) {
  const send = (status, body, type = 'application/json; charset=utf-8') => { res.writeHead(status, { ...cors, 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(typeof body === 'string' ? body : JSON.stringify(body, null, 2)); };
  try {
    const p = url.pathname.replace(/\/+$/, '') || '/agent-native';
    const tools = await loadTools();
    const branch = url.searchParams.get('_branch') || url.searchParams.get('branch') || req.headers['x-branch'] || null;
    const base = `http://127.0.0.1:${port || req.socket.localPort}`;
    const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v.join(', ') : v]));
    if (req.method === 'GET' && (p === '/agent-native' || p === '/agent-native/info')) {
      if (url.searchParams.get('format') === 'json' || String(req.headers.accept || '').includes('application/json')) return send(200, { ...GUIDE, tools: tools.map(describe) });
      return send(200, html(tools), 'text/html; charset=utf-8');
    }
    if (req.method === 'GET' && p === '/agent-native/tools') return send(200, { tools: tools.map(describe) });
    const m = p.match(/^\/agent-native\/tools\/([\w.]+)$/);
    if (m && req.method === 'POST') {
      const args = await readBody(req);
      return send(200, await callTool(m[1], args, { headers, branch, base }));
    }
    if (p === '/agent-native/mcp' && req.method === 'POST') {
      const msg = await readBody(req);
      const reply = (result) => ({ jsonrpc: '2.0', id: msg.id ?? null, result });
      if (msg.method === 'initialize') return send(200, reply({ protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'healthcare-insilico-agent-native', version: '1' }, instructions: `${GUIDE.what} ${GUIDE.conventions.join(' ')}` }));
      if (msg.method === 'notifications/initialized') { res.writeHead(202, cors); return res.end(); }
      if (msg.method === 'tools/list') return send(200, reply({ tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations })) }));
      if (msg.method === 'tools/call') {
        try {
          const out = await callTool(msg.params?.name, msg.params?.arguments || {}, { headers, branch, base });
          return send(200, reply({ content: [{ type: 'text', text: JSON.stringify(out.result, null, 2) }], structuredContent: out.result, isError: false }));
        } catch (e) { return send(200, reply({ content: [{ type: 'text', text: `Error ${e.status || 500}: ${e.message}` }], isError: true })); }
      }
      return send(200, { jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32601, message: `Unknown method ${msg.method}` } });
    }
    return send(404, { error: `No route ${req.method} ${p}. See /agent-native/info.` });
  } catch (e) {
    const status = e.status && e.status >= 400 && e.status < 600 ? e.status : 500;
    if (status >= 500) console.error(e);
    return send(status, { error: e.message, upstream: e.upstream || undefined });
  }
}
