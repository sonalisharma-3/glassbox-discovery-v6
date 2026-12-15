// Tests use placeholder data only (MRN-0001, YYYY-style invented dates, CODE-1). No server, no database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTools, runTool, argsFromQuery } from '../../server/agent-native/index.mjs';
import { wallToMs, fmt, toMs, parseInputTime, zoneChoice, sameMinute } from '../../server/agent-native/lib/time.mjs';
import { branchOf, createApi } from '../../server/agent-native/lib/client.mjs';

test('every tool is named area.verb_object, declares read-only or not, and documents itself', async () => {
  const tools = await loadTools();
  assert.ok(tools.length >= 1);
  for (const t of tools) {
    assert.match(t.name, /^[a-z]+\.[a-z]+(_[a-z]+)+$/);
    assert.equal(typeof t.annotations.readOnlyHint, 'boolean');
    assert.equal(t.inputSchema.type, 'object');
    for (const k of ['title', 'description', 'friction', 'output']) assert.ok(t[k] && t[k].length > 10, `${t.name}.${k}`);
    assert.equal(typeof t.example, 'object');
    for (const k of Object.keys(t.example)) assert.ok(t.inputSchema.properties[k], `${t.name}: example uses undeclared argument ${k}`);
  }
  assert.equal(new Set(tools.map((t) => t.name)).size, tools.length);
});

test('no tool takes a role argument or can change a status', async () => {
  for (const t of await loadTools()) {
    const props = Object.keys(t.inputSchema.properties || {});
    for (const banned of ['role', 'as_role', 'status', 'sign', 'finalize', 'verify', 'approve', 'deny']) assert.ok(!props.includes(banned), `${t.name} has argument ${banned}`);
  }
});

test('info.describe_tools lists the whole registry', async () => {
  const out = await runTool('info.describe_tools', {}, { api: { branch: 'test-branch', role: 'nurse', calls: [] } });
  assert.equal(out.tools.length, (await loadTools()).length);
  assert.equal(out.branch, 'test-branch');
  const one = await runTool('info.describe_tools', { tool: 'info.describe_tools' }, { api: { branch: 'b', calls: [] } });
  assert.equal(one.tools.length, 1);
});

test('times: wall clock round trip, zone is explicit, offsets respected', () => {
  const ms = wallToMs('2100-01-02 03:04', 'America/New_York');
  assert.equal(fmt(ms, 'America/New_York'), '2100-01-02 03:04');
  assert.equal(fmt(ms, 'UTC'), '2100-01-02 08:04');
  assert.equal(fmt(toMs('2100-01-02T03:04:00-05:00', 'UTC'), 'UTC'), '2100-01-02 08:04');
  assert.equal(fmt(toMs('2100-01-02T03:04:00', 'UTC'), 'UTC'), '2100-01-02 03:04'); // no offset: read as wall clock
  assert.equal(toMs(null, 'UTC'), null);
  assert.ok(sameMinute(parseInputTime('2100-01-02 03:04', 'UTC'), toMs('2100-01-02T03:04:59Z', 'UTC')));
  assert.throws(() => parseInputTime('yesterday', 'UTC'), /Cannot read/);
  assert.equal(zoneChoice('UTC').used, 'UTC');
  assert.match(zoneChoice().why, /default/);
  assert.throws(() => zoneChoice('Not/AZone'), /Unknown time_zone/);
});

test('branch is required and never defaults to main', () => {
  const url = new URL('http://x/agent-native/run/a.b_c');
  assert.throws(() => branchOf(url, {}, {}), /never default to the main record/);
  assert.equal(branchOf(new URL('http://x/?branch=b1'), {}, {}), 'b1');
  assert.equal(branchOf(url, { branch: 'b2' }, {}), 'b2');
  assert.equal(branchOf(url, {}, { 'x-branch': 'b3' }), 'b3');
});

test('the API client forwards the caller identity, adds the branch, and has no way to set a role', async () => {
  const seen = [];
  const fetchImpl = async (u, init) => { seen.push({ u, init }); return { ok: true, status: 200, text: async () => JSON.stringify({ entry: [{ resource: { resourceType: 'Patient', id: 'p1' } }] }) }; };
  const api = createApi({ origin: 'http://127.0.0.1:1', headers: { 'x-role': 'nurse', cookie: 'c=1', 'x-other': 'no' }, branch: 'b1', tool: 't', fetchImpl });
  const rows = await api.resources('/fhir/R4/Patient', { identifier: 'MRN-0001' });
  assert.equal(rows[0].id, 'p1');
  assert.match(seen[0].u, /_branch=b1/);
  assert.equal(seen[0].init.headers['x-role'], 'nurse');
  assert.equal(seen[0].init.headers['x-other'], undefined);
  assert.equal(seen[0].init.method, 'GET');
  assert.equal(api.calls.length, 1);
});

test('a refusal from the platform is passed on, not hidden', async () => {
  const fetchImpl = async () => ({ ok: false, status: 403, text: async () => JSON.stringify({ issue: [{ diagnostics: 'This role may not read Observation' }] }) });
  const api = createApi({ origin: 'http://127.0.0.1:1', headers: {}, branch: 'b1', fetchImpl });
  await assert.rejects(() => api.get('/fhir/R4/Observation', {}), (e) => e.status === 403 && /may not read/.test(e.message));
});

test('query-string arguments parse JSON lists and numbers, keep text', () => {
  const a = argsFromQuery(new URLSearchParams('branch=b&mrn=MRN-0001&limit=5&queries=%5B%7B%22n%22%3A1%7D%5D&at=2100-01-02%2003%3A04'));
  assert.deepEqual(a, { mrn: 'MRN-0001', limit: 5, queries: [{ n: 1 }], at: '2100-01-02 03:04' });
});
