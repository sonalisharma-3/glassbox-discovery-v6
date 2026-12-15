// The only way agent-native tools reach the record: the platform's own HTTP API, on the same server, with the
// caller's own credentials. Nothing here imports the store or the database, so roles, consent, branch isolation
// and the audit log behave exactly as they do for the human GUI.

const FORWARD = ['cookie', 'authorization', 'x-role', 'x-user-id', 'x-break-glass'];

export class ApiError extends Error {
  constructor(status, message, where) { super(message); this.status = status; this.where = where; }
}

/** Branch named by the caller. Tools never fall back to the main record silently. */
export function branchOf(url, args = {}, headers = {}) {
  const b = args.branch || url.searchParams.get('branch') || url.searchParams.get('_branch') || headers['x-branch'] || '';
  if (!b) throw new ApiError(400, 'No branch given. Pass branch=<your branch> (query string, "branch" argument or X-Branch header). Agent-native tools never default to the main record.', 'agent-native');
  return String(b);
}

export function createApi({ origin, headers = {}, branch, tool = 'agent-native', fetchImpl = fetch }) {
  const out = {};
  for (const k of FORWARD) if (headers[k]) out[k] = headers[k];
  if (!headers['x-reasoning']) out['x-reasoning'] = encodeURIComponent(`agent-native tool ${tool}`); else out['x-reasoning'] = headers['x-reasoning'];
  const calls = [];
  async function request(method, path, params = {}, body = null) {
    const q = new URLSearchParams({ ...params, _branch: branch });
    const shown = `${method} ${path}?${q}`;
    calls.push(shown);
    const res = await fetchImpl(`${origin}${path}?${q}`, { method, headers: { ...out, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    if (!res.ok) {
      const msg = json?.issue?.map((i) => i.diagnostics).filter(Boolean).join(' ') || json?.error || text.slice(0, 300) || `HTTP ${res.status}`;
      throw new ApiError(res.status, `${msg} (platform answered ${res.status} to ${method} ${path} for the caller's role)`, shown);
    }
    return json;
  }
  return {
    branch, calls,
    role: headers['x-role'] ? String(headers['x-role']) : (headers.cookie || headers.authorization ? 'from the caller\'s session' : 'unspecified'),
    get: (path, params) => request('GET', path, params),
    /** Every resource of a FHIR search or $everything bundle. */
    async resources(path, params) { const b = await request('GET', path, params); return (b?.entry || []).map((e) => e.resource).filter(Boolean); },
  };
}
