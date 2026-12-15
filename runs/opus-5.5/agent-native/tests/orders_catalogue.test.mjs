import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../../server/agent-native/index.mjs';
import { entries, search } from '../../server/agent-native/tools/orders_catalogue.mjs';
import { ctxHeaders } from './helpers.mjs';

// Generic placeholder catalogue (not platform data).
const CAT = {
  verified: false,
  problems: [{ code: 'A00.10', name: 'Example disease one' }, { code: 'A00.2', name: 'Example disease two' }, { code: 'B11.9', name: 'Other example' }],
  labs: [{ code: '1111-1', name: 'Example serum level' }], panels: [],
  imaging: [{ code: '1234-5', name: 'CT Region', modality: 'CT' }, { code: '99990', name: 'CT Region without contrast (CPT 99990)', modality: 'CT' }],
  pathology: [], procedures: [{ code: '2222-2', name: 'Example tracing', category: 'ecg' }],
};

test('entries: labels are built the way the chart picker builds them', () => {
  const e = entries(CAT);
  assert.ok(e.some((x) => x.type_exactly === undefined && x.label === 'A00.10 Example disease one'));
  assert.ok(e.some((x) => x.label === 'CT Region without contrast (CPT 99990) (CT) · LOINC 99990'));
  assert.ok(e.some((x) => x.label === 'Example tracing · LOINC 2222-2'));
});
test('search: exact, prefix, words, and explicit not-found with nearest', () => {
  const e = entries(CAT);
  assert.equal(search(e, 'A00.2').match, 'exact code');
  const p = search(e, 'A00.x'); assert.equal(p.match, 'code prefix'); assert.equal(p.hits.length, 2);
  assert.equal(search(e, '99990').hits[0].code, '99990');
  const miss = search(e, '99991'); assert.equal(miss.match, 'none'); assert.equal(miss.nearest[0].code, '99990');
  assert.equal(search(e, 'ct region').hits.length, 2);
  const w = search(e, 'angiogram region'); assert.equal(w.match, 'none'); assert.ok(w.nearest.length >= 1);
  assert.equal(search(e, 'Z99.9').match, 'none');
});
test('tool: GET catalogue only, states defaults and not-found plainly', async () => {
  const calls = [];
  const f = async (url, init = {}) => { calls.push([init.method, new URL(url).pathname]); return { ok: true, status: 200, text: async () => JSON.stringify(CAT) }; };
  const r = (await callTool('orders.search_catalogue', { queries: ['A00.x', 'CPT-CODE'] }, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: f })).result;
  assert.equal(r.defaults.kind, 'any');
  assert.equal(r.results[0].in_catalogue, true); assert.equal(r.results[0].hits[0].type_exactly, 'A00.10 Example disease one');
  assert.equal(r.results[1].in_catalogue, false); assert.match(r.results[1].not_found, /not among/);
  assert.ok(calls.every(([m]) => (m || 'GET') === 'GET'));
  const r2 = (await callTool('orders.search_catalogue', { queries: ['CT'], kind: 'problem' }, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: f })).result;
  assert.equal(r2.results[0].in_catalogue, false);
});
