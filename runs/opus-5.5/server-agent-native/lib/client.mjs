// HTTP client for agent-native tools. Every read and write goes through the platform's own HTTP API
// (FHIR, /api/*), carrying the CALLER's identity headers unchanged, so roles, consent, audit and
// safety checks apply exactly as they do for the GUI. There is no role parameter anywhere.

const FORWARD = ['cookie', 'authorization', 'x-role', 'x-user-id', 'x-reasoning', 'x-break-glass'];

export class ToolError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; Object.assign(this, extra); }
}

/**
 * @param {object} o
 * @param {Record<string,string>} o.headers  caller's request headers (lower-case keys)
 * @param {string} o.branch                   record branch (required)
 * @param {string} o.base                     e.g. http://127.0.0.1:5410
 * @param {Function} [o.fetchImpl]            injectable for tests
 */
export function createClient({ headers = {}, branch, base, fetchImpl = globalThis.fetch }) {
  if (!branch) throw new ToolError(400, 'A record branch is required: pass ?_branch=<your-branch> (or header X-Branch). Tools never default to the main record.');
  const fwd = {};
  for (const k of FORWARD) if (headers[k]) fwd[k] = headers[k];
  const withBranch = (path, params = {}) => {
    const u = new URL(path, base);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
    u.searchParams.set('_branch', branch);
    return u;
  };
  async function call(method, path, { params, body, extraHeaders } = {}) {
    const u = withBranch(path, params);
    const res = await fetchImpl(u, {
      method,
      headers: { ...fwd, ...(body ? { 'content-type': 'application/json' } : {}), ...(extraHeaders || {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null; try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text.slice(0, 500) }; }
    if (!res.ok) {
      const msg = json?.issue?.[0]?.diagnostics || json?.error || `${method} ${u.pathname} answered ${res.status}`;
      throw new ToolError(res.status, msg, { upstream: { method, path: u.pathname, status: res.status, body: json } });
    }
    return json;
  }
  return {
    branch,
    role: headers['x-role'] || null,
    get: (path, params) => call('GET', path, { params }),
    post: (path, body, params, extraHeaders) => call('POST', path, { body, params, extraHeaders }),
    put: (path, body, params, extraHeaders) => call('PUT', path, { body, params, extraHeaders }),
    del: (path, params) => call('DELETE', path, { params }),
  };
}
