import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../../server/agent-native/index.mjs';
import { mrnRange, routeOf, medMatches, ANTIBACTERIAL_TERMS } from '../../server/agent-native/tools/research_prescreen.mjs';
import { ctxHeaders, obs, PID } from './helpers.mjs';

test('mrnRange keeps prefix and width; refuses mixed prefixes', () => {
  assert.deepEqual(mrnRange('MRN-0008', 'MRN-0011'), ['MRN-0008', 'MRN-0009', 'MRN-0010', 'MRN-0011']);
  assert.throws(() => mrnRange('MRN-0001', 'XYZ-0002'));
});
test('route basis and antibacterial stems', () => {
  assert.deepEqual(routeOf({ route: 'Intravenous', name: 'X' }), { route: 'intravenous', basis: 'recorded route' });
  assert.equal(routeOf({ route: null, name: 'Drugcillin IV' }).basis, 'product name');
  assert.equal(routeOf({ route: null, name: 'Drugmycin Oral Liquid' }).route, 'oral');
  assert.equal(medMatches({ name: 'Examplecillin 1 g' }, ANTIBACTERIAL_TERMS), 'cillin');
  assert.equal(medMatches({ name: 'Amphotericin B' }, ANTIBACTERIAL_TERMS), null);
});

// Two placeholder patients: P1 meets all within 24 h of ED arrival; P2 has a low lab and no vital.
const P2 = '00000000-0000-4000-8000-000000000002';
const pat = (id, mrn) => ({ resourceType: 'Patient', id, identifier: [{ type: { coding: [{ code: 'MR' }] }, value: mrn }] });
const enc = (id, start) => ({ resourceType: 'Encounter', id, class: { code: 'EMER' }, period: { start } });
const adm = (id, name, route, when) => ({ resourceType: 'MedicationAdministration', id, status: 'completed', medicationCodeableConcept: { text: name }, dosage: { route: { text: route } }, effectiveDateTime: when });
const vit = (id, sbp, when) => ({ resourceType: 'Observation', id, code: { coding: [{ code: 'BP-PANEL', display: 'Blood pressure panel' }] }, component: [{ code: { coding: [{ code: 'SBP-CODE', display: 'Systolic' }] }, valueQuantity: { value: sbp, unit: 'mmHg' } }], effectiveDateTime: when });
const charts = {
  [PID]: [pat(PID, 'MRN-0001'), enc('E1', '2100-01-01T10:00:00-05:00'), adm('A1', 'Examplecillin', 'intravenous', '2100-01-01T11:00:00-05:00'),
    obs('L1', 'Analyte', 'LAB-CODE', 3.1, 'mmol/L', '2100-01-01T10:30:00-05:00'), vit('V1', 88, '2100-01-01T12:00:00-05:00'),
    { resourceType: 'Condition', id: 'C1', code: { coding: [{ system: 'icd10', code: 'Z00.9' }] } }],
  [P2]: [pat(P2, 'MRN-0002'), enc('E2', '2100-02-01T10:00:00-05:00'), adm('A2', 'Examplecillin', 'intravenous', '2100-02-01T11:00:00-05:00'),
    obs('L2', 'Analyte', 'LAB-CODE', 1.2, 'mmol/L', '2100-02-01T10:30:00-05:00'), obs('L3', 'Analyte', 'LAB-CODE', 4.0, 'mmol/L', '2100-02-03T10:30:00-05:00')],
};
const f = async (url, init = {}) => {
  const u = new URL(url); const ok = (b) => ({ ok: true, status: 200, text: async () => JSON.stringify(b) });
  if ((init.method || 'GET') !== 'GET') throw new Error('write attempted');
  const ev = u.pathname.match(/Patient\/([^/]+)\/\$everything/); if (ev) return ok({ entry: (charts[ev[1]] || []).map((r) => ({ resource: r })) });
  if (u.pathname === '/fhir/R4/Patient') { const id = u.searchParams.get('identifier'); const hit = Object.values(charts).map((c) => c[0]).filter((p) => p.identifier[0].value === id); return ok({ entry: hit.map((r) => ({ resource: r })) }); }
  return { ok: false, status: 404, text: async () => '{}' };
};
const CRIT = [{ label: 'iv abx', kind: 'medication', class: 'antibacterial', route: 'intravenous' }, { label: 'lab', kind: 'lab', codes: ['LAB-CODE'], op: '>=', value: 2 }, { label: 'sbp', kind: 'vital', codes: ['SBP-CODE'], op: '<', value: 100 }];

test('tool: candidates, near-misses with not met vs not documented, exclusions, not found, no writes', async () => {
  const run = (extra) => callTool('research.prescreen_cohort', { mrn_range: { from: 'MRN-0001', to: 'MRN-0003' }, criteria: CRIT, ...extra }, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: f }).then((x) => x.result);
  const r = await run({});
  assert.equal(r.defaults.window_hours, 24); assert.deepEqual(r.not_found, ['MRN-0003']);
  assert.equal(r.candidates.length, 1); assert.equal(r.candidates[0].mrn, 'MRN-0001'); assert.equal(r.candidates[0].evidence.sbp[0].value, 88);
  const nm = r.near_misses[0]; assert.equal(nm.mrn, 'MRN-0002');
  assert.ok(nm.failed.some((x) => /^lab: not met/.test(x)), 'lab outside window is not counted'); assert.ok(nm.failed.some((x) => /^sbp: not documented/.test(x)));
  const r2 = await run({ exclude_codes: ['Z00.x'] });
  assert.equal(r2.candidates.length, 0); assert.equal(r2.excluded_after_meeting_criteria[0].mrn, 'MRN-0001');
  const r3 = await run({ window_hours: 72 });
  assert.ok(r3.near_misses[0].failed.every((x) => !/^lab/.test(x)), 'override widens the window');
  await assert.rejects(callTool('research.prescreen_cohort', { mrns: ['MRN-0001'] }, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: f }));
});
test('ICU input records imply IV with a stated basis', () => {
  const r = routeOf({ route: null, name: 'Examplecillin', source: 'ICU input record' });
  assert.equal(r.route, 'intravenous'); assert.match(r.basis, /implied/);
});
