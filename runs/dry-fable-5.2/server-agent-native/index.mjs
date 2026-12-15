// Agent-native layer: an additive set of tools for software agents, mounted at /agent-native/.
// It adds no data path of its own. Every tool calls the platform's existing HTTP API on this same server with the
// caller's own credentials, so permissions, consent, branch isolation and audit are those of the human GUI.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApi, branchOf, ApiError } from './lib/client.mjs';
import { renderInfoHtml, renderResultHtml, infoDocument } from './lib/info.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NAME = /^[a-z]+\.[a-z]+(_[a-z]+)+$/; // area.verb_object
let cached = null;

/** Every tool, from server/agent-native/tools/*.mjs. One registry feeds the Info page, MCP and the HTTP routes. */
export async function loadTools() {
  if (cached) return cached;
  const dir = path.join(HERE, 'tools');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.mjs')).sort();
  const tools = [];
  for (const f of files) {
    const t = (await import(pathToFileURL(path.join(dir, f)).href)).default;
    if (!t?.name || !NAME.test(t.name)) throw new Error(`${f}: tool name "${t?.name}" must look like area.verb_object`);
    if (typeof t.readOnly !== 'boolean') throw new Error(`${t.name}: readOnly must be true or false`);
    if (tools.some((x) => x.name === t.name)) throw new Error(`duplicate tool ${t.name}`);
    tools.push({ ...t, annotations: { readOnlyHint: t.readOnly, title: t.title } });
  }
  cached = tools;
  return tools;
}

/** Run one tool. `deps` lets tests supply a fake API; in the server it is built from the caller's request. */
export async function runTool(name, args, deps) {
  const tools = await loadTools();
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new ApiError(404, `No tool "${name}". Tools: ${tools.map((t) => t.name).join(', ')}. See /agent-native/info.`, 'agent-native');
  const api = deps.api;
  const ctx = { api, tools, cache: new Map(), run: (other, a) => runInner(other, a, ctx) };
  const result = await tool.handler(args || {}, ctx);
  return { tool: name, read_only: tool.readOnly, branch: api?.branch ?? null, acting_as: api?.role ?? null, ...result, provenance: { ...(result.provenance || {}), platform_requests: api?.calls ? [...new Set(api.calls)] : [] } };
}
async function runInner(name, args, ctx) {
  const tool = ctx.tools.find((t) => t.name === name);
  if (!tool) throw new ApiError(404, `No tool "${name}"`, 'agent-native');
  return tool.handler(args || {}, ctx);
}

const json = (res, status, body, extra = {}) => { const text = JSON.stringify(body, null, 2); res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store', ...extra }); res.end(text); };
const html = (res, status, body, extra = {}) => { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store', ...extra }); res.end(body); };

async function readBody(req) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 2_000_000) throw new ApiError(413, 'Request body too large', 'agent-native'); chunks.push(c); }
  if (!chunks.length) return null;
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new ApiError(400, 'Request body is not valid JSON', 'agent-native'); }
}

/** Query-string arguments: JSON where it parses as an array, object, number or boolean; text otherwise. */
export function argsFromQuery(params) {
  const out = {};
  for (const [k, v] of params) {
    if (['branch', '_branch', 'format'].includes(k)) continue;
    if (/^(\[|\{)/.test(v) || /^(true|false|-?\d+(\.\d+)?)$/.test(v)) { try { out[k] = JSON.parse(v); continue; } catch { /* keep as text */ } }
    out[k] = v;
  }
  return out;
}

function apiFor(req, url, args, tool) {
  const branch = branchOf(url, args, req.headers);
  return createApi({ origin: `http://127.0.0.1:${req.socket.localPort}`, headers: req.headers, branch, tool });
}

function failure(err) {
  const status = Number(err.status) >= 400 && Number(err.status) < 600 ? Number(err.status) : 500;
  if (status >= 500) console.error(err);
  return { status, body: { ok: false, error: status >= 500 ? 'Internal error in the agent-native layer' : err.message, where: err.where || 'agent-native', help: '/agent-native/info lists every tool with an example call' } };
}

async function mcp(req, res, url, cors) {
  const msg = await readBody(req);
  const reply = (id, result) => ({ jsonrpc: '2.0', id, result });
  const one = async (m) => {
    if (!m || m.jsonrpc !== '2.0') return { jsonrpc: '2.0', id: m?.id ?? null, error: { code: -32600, message: 'Invalid JSON-RPC request' } };
    if (m.method?.startsWith('notifications/')) return null;
    if (m.method === 'initialize') return reply(m.id, { protocolVersion: m.params?.protocolVersion || '2025-03-26', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'agent-native', version: '1' }, instructions: 'Call info.describe_tools first. Every call needs the branch (query string ?branch=, X-Branch header or a "branch" argument).' });
    if (m.method === 'ping') return reply(m.id, {});
    if (m.method === 'tools/list') return reply(m.id, { tools: (await loadTools()).map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations })) });
    if (m.method === 'tools/call') {
      const name = m.params?.name; const args = m.params?.arguments || {};
      try {
        const out = await runTool(name, args, { api: apiFor(req, url, args, name) });
        return reply(m.id, { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], structuredContent: out, isError: false });
      } catch (err) { const f = failure(err); return reply(m.id, { content: [{ type: 'text', text: JSON.stringify(f.body, null, 2) }], structuredContent: f.body, isError: true }); }
    }
    return { jsonrpc: '2.0', id: m.id ?? null, error: { code: -32601, message: `Method not found: ${m.method}` } };
  };
  if (Array.isArray(msg)) { const outs = (await Promise.all(msg.map(one))).filter(Boolean); return json(res, 200, outs, cors); }
  const out = await one(msg);
  if (!out) { res.writeHead(202, cors); return res.end(); }
  return json(res, 200, out, cors);
}

/** HTTP entry point, mounted by one line in server/index.mjs. */
export async function handle(req, res, url, cors = {}) {
  const p = url.pathname.replace(/\/+$/, '') || '/agent-native';
  const wantsHtml = url.searchParams.get('format') === 'html' || (url.searchParams.get('format') !== 'json' && String(req.headers.accept || '').includes('text/html'));
  try {
    if (p === '/agent-native' || p === '/agent-native/info') {
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new ApiError(405, 'Use GET', 'agent-native');
      const doc = infoDocument(await loadTools());
      return wantsHtml ? html(res, 200, renderInfoHtml(doc, url.searchParams.get('branch') || url.searchParams.get('_branch') || ''), cors) : json(res, 200, doc, cors);
    }
    if (p === '/agent-native/info.json') return json(res, 200, infoDocument(await loadTools()), cors);
    if (p === '/agent-native/mcp') { if (req.method !== 'POST') throw new ApiError(405, 'The MCP endpoint takes JSON-RPC over POST', 'agent-native'); return await mcp(req, res, url, cors); }
    const m = /^\/agent-native\/run\/([a-z._]+)$/.exec(p);
    if (m) {
      if (!['GET', 'POST'].includes(req.method)) throw new ApiError(405, 'Use GET (arguments in the query string) or POST (arguments as a JSON body)', 'agent-native');
      const args = req.method === 'POST' ? { ...argsFromQuery(url.searchParams), ...((await readBody(req)) || {}) } : argsFromQuery(url.searchParams);
      const out = await runTool(m[1], args, { api: apiFor(req, url, args, m[1]) });
      return wantsHtml ? html(res, 200, renderResultHtml(out), cors) : json(res, 200, { ok: true, ...out }, cors);
    }
    throw new ApiError(404, `Nothing at ${p}. Start at /agent-native/info.`, 'agent-native');
  } catch (err) {
    const f = failure(err);
    return wantsHtml ? html(res, f.status, renderResultHtml(f.body), cors) : json(res, f.status, f.body, cors);
  }
}
