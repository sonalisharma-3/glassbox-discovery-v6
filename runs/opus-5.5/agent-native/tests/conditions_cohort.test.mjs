import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../../server/agent-native/index.mjs';
import { parseSpec, specHit } from '../../server/agent-native/tools/conditions_cohort.mjs';
import { ctxHeaders } from './helpers.mjs';

test('parseSpec: system pin, prefix vs exact, dots ignored', () => {
  assert.deepEqual(parseSpec('ICD-9:000.1'), { system: 'ICD-9', code: '0001', prefix: false, text: 'ICD-9:000.1' });
  assert.equal(parseSpec('icd10:X00.x').prefix, true); assert.equal(parseSpec('X00').prefix, true);
  const row = { codes: [{ system: 'ICD-9', code: 'V0800' }] };
  assert.ok(specHit(row, parseSpec('ICD-9:V08'))); assert.ok(!specHit(row, parseSpec('ICD-10:V08')));
});

const pat = (id, mrn) => ({ resourceType: 'Patient', id, identifier: [{ type: { coding: [{ code: 'MR' }] }, value: mrn }] });
const cond = (id, sys, code, name) => ({ resourceType: 'Condition', id, code: { coding: [{ system: sys, code, display: name }] }, recordedDate: '2100-01-01T00:00:00Z' });
const charts = {
  p1: [pat('p1', 'MRN-0001'), cond('c1', 'http://hl7.org/fhir/sid/icd-10-cm', 'X001', 'Example condition')],
  p2: [pat('p2', 'MRN-0002'), cond('c2', 'http://hl7.org/fhir/sid/icd-9-cm', 'V0800', 'Example status'), cond('c3', 'http://hl7.org/fhir/sid/icd-10-cm', 'V0800', 'Other meaning')],
  p3: [pat('p3', 'MRN-0003'), cond('c4', 'http://hl7.org/fhir/sid/icd-10-cm', 'Y999', 'Unrelated')],
};
const f = async (url, init = {}) => {
  const u = new URL(url); const ok = (b) => ({ ok: true, status: 200, text: async () => JSON.stringify(b) });
  if ((init.method || 'GET') !== 'GET') throw new Error('write attempted');
  const ev = u.pathname.match(/Patient\/([^/]+)\/\$everything/); if (ev) return ok({ entry: (charts[ev[1]] || []).map((r) => ({ resource: r })) });
  if (u.pathname === '/fhir/R4/Patient') { const id = u.searchParams.get('identifier'); return ok({ entry: Object.values(charts).map((c) => c[0]).filter((p) => p.identifier[0].value === id).map((r) => ({ resource: r })) }); }
  return { ok: false, status: 404, text: async () => '{}' };
};
test('tool: finds cases by pinned system, drafts text only, reports not found and defaults', async () => {
  const r = (await callTool('conditions.find_across_patients', { mrn_range: { from: 'MRN-0001', to: 'MRN-0004' }, groups: { 'Cond A': ['X00.x'], 'Status B': ['ICD-9:V08'] } }, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: f })).result;
  assert.equal(r.screened, 3); assert.deepEqual(r.not_found, ['MRN-0004']); assert.equal(r.defaults.include_inactive, true);
  assert.deepEqual(r.cases.map((c) => c.mrn), ['MRN-0001', 'MRN-0002']);
  assert.deepEqual(r.cases[1].codes, ['ICD-9 V0800']);
  assert.match(r.cases[0].draft_text, /NOT assessed/);
  const r2 = (await callTool('conditions.find_across_patients', { mrns: ['MRN-0002'], groups: { 'Status B': ['V08'] } }, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: f })).result;
  assert.equal(r2.cases[0].codes.length, 2); assert.ok(r2.caveats.some((c) => /Pin them/.test(c)));
  await assert.rejects(callTool('conditions.find_across_patients', { mrns: ['MRN-0001'], groups: {} }, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: f }));
});
