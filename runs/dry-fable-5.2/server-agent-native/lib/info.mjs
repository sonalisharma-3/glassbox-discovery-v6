// The Info document (one source for /agent-native/info, info.describe_tools and MCP) and plain HTML rendering.
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function infoDocument(tools) {
  return {
    name: 'agent-native tools',
    purpose: 'Tools for software agents working in the hospital record. They read through the platform\'s own API as the caller\'s role, so they show exactly what that role may see in the GUI, and every read is audited the same way.',
    how_to_call: {
      http_get: '/agent-native/run/<tool>?branch=<branch>&<argument>=<value>   (add &format=html for a readable page)',
      http_post: 'POST /agent-native/run/<tool>?branch=<branch> with a JSON body of arguments',
      mcp: 'POST /agent-native/mcp?branch=<branch> (JSON-RPC 2.0: initialize, tools/list, tools/call)',
      identity: 'Send the same credentials you use for the platform (session cookie, or the X-Role / X-User-Id headers in demo mode). There is no role argument: tools act only as the caller.',
      branch: 'Required on every call. Tools never fall back to the main record.',
    },
    conventions: {
      times: 'Times are returned as "YYYY-MM-DD HH:MM" in the zone named in time_zone.used (default UTC; the GUI prints browser-local time, so pass time_zone if your times come from a GUI in another zone), always with the raw stored timestamp beside them. Input times use the same format and zone; pass time_zone to change it.',
      provenance: 'Every value carries the record it came from (for example "Observation/<id>") and each response lists the platform requests it made.',
      missing: '"not documented" is reported as such and is never turned into "normal" or "negative". Empty results say what was looked for and where.',
      defaults: 'Each response has a "choices" block: what the tool chose where a choice changes the answer, why, and how to override it.',
      safety: 'No tool signs, finalises, verifies, amends, approves or denies anything. All tools here are read-only.',
    },
    tools: tools.map((t) => ({
      name: t.name, title: t.title, read_only: t.readOnly, description: t.description,
      removes_friction: t.friction, inputs: t.inputSchema, outputs: t.output, example: t.example,
    })),
  };
}

const PAGE = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><style>body{font:14px/1.45 system-ui,sans-serif;margin:1.5rem;max-width:72rem}code,pre{font:12px/1.4 ui-monospace,monospace;background:#f4f4f4;padding:.1rem .3rem;border-radius:3px}pre{padding:.6rem;overflow:auto}table{border-collapse:collapse;margin:.5rem 0}td,th{border:1px solid #ccc;padding:.25rem .5rem;text-align:left;vertical-align:top}h2{margin-top:2rem;border-top:1px solid #ddd;padding-top:1rem}.ro{color:#060}.rw{color:#a00}</style></head><body>${body}</body></html>`;

export function renderInfoHtml(doc, branch) {
  const b = branch ? `?branch=${encodeURIComponent(branch)}` : '?branch=YOUR-BRANCH';
  const kv = (o) => `<table>${Object.entries(o).map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>`;
  const tool = (t) => `<h2 id="${esc(t.name)}"><code>${esc(t.name)}</code> — ${esc(t.title)} <small class="${t.read_only ? 'ro' : 'rw'}">${t.read_only ? 'read-only' : 'WRITES'}</small></h2>
<p>${esc(t.description)}</p><p><b>Friction it removes:</b> ${esc(t.removes_friction)}</p>
<h3>Inputs</h3><table><tr><th>argument</th><th>type</th><th>meaning</th></tr>${Object.entries(t.inputs.properties || {}).map(([k, v]) => `<tr><td><code>${esc(k)}</code>${(t.inputs.required || []).includes(k) ? ' (required)' : ''}</td><td>${esc(v.type || '')}${v.enum ? `: ${esc(v.enum.join(' | '))}` : ''}</td><td>${esc(v.description || '')}${v.default !== undefined ? ` Default: <code>${esc(JSON.stringify(v.default))}</code>.` : ''}</td></tr>`).join('')}</table>
<h3>Outputs</h3><p>${esc(t.outputs)}</p>
<h3>Example</h3><pre>GET /agent-native/run/${esc(t.name)}${esc(b)}${Object.entries(t.example || {}).map(([k, v]) => `&amp;${esc(k)}=${esc(encodeURIComponent(typeof v === 'string' ? v : JSON.stringify(v)))}`).join('')}

MCP tools/call arguments: ${esc(JSON.stringify(t.example || {}))}</pre>`;
  return PAGE('Agent-native tools', `<h1>Agent-native tools</h1><p>${esc(doc.purpose)}</p>
<p>Machine-readable copy of this page: <a href="/agent-native/info.json${esc(b)}">/agent-native/info.json</a> or the tool <code>info.describe_tools</code>.</p>
<h3>How to call</h3>${kv(doc.how_to_call)}<h3>Conventions</h3>${kv(doc.conventions)}
<h3>Tools</h3><table><tr><th>tool</th><th>access</th><th>what it does</th></tr>${doc.tools.map((t) => `<tr><td><a href="#${esc(t.name)}"><code>${esc(t.name)}</code></a></td><td>${t.read_only ? 'read-only' : 'writes'}</td><td>${esc(t.title)}</td></tr>`).join('')}</table>
${doc.tools.map(tool).join('\n')}`);
}

function cell(v) {
  if (v == null) return '<i>not documented</i>';
  if (Array.isArray(v) && v.length && v.every((x) => x && typeof x === 'object' && !Array.isArray(x))) return table(v);
  if (typeof v === 'object') return `<pre>${esc(JSON.stringify(v, null, 1))}</pre>`;
  return esc(v);
}
function table(rows) {
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return `<table><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr>${rows.map((r) => `<tr>${cols.map((c) => `<td>${cell(r[c])}</td>`).join('')}</tr>`).join('')}</table>`;
}

/** Any tool result as a readable page: scalars first, then each list as a table. */
export function renderResultHtml(out) {
  const parts = Object.entries(out).map(([k, v]) => `<h3>${esc(k)}</h3>${cell(v)}`);
  return PAGE(out.tool || 'agent-native', `<h1>${esc(out.tool || 'agent-native')}</h1>${parts.join('')}`);
}
