import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../../server/agent-native/index.mjs';
import { labMatches, medMatches, sumDoses } from '../../server/agent-native/tools/imaging_film_context.mjs';
import { ctxHeaders } from './helpers.mjs';

test('helpers: lab spacing-insensitive match, med code match, dose totals per unit+route', () => {
  assert.ok(labMatches({ name: 'NTproBNP' }, 'NT-proBNP'));
  assert.ok(!labMatches({ name: 'Creatine Kinase (CK)' }, 'creatinine'));
  assert.equal(medMatches({ name: 'DRUG-CODE-A · 20 mg' }, ['furosemide'], ['DRUG-CODE-A']), 'DRUG-CODE-A');
  assert.deepEqual(sumDoses([{ dose: 20, dose_unit: 'mg', route_used: 'intravenous' }, { dose: 40, dose_unit: 'mg', route_used: 'intravenous' }, { dose: 40, dose_unit: 'mg', route_used: 'route not recorded' }, { dose: null }]),
    [{ total: 60, unit: 'mg', route: 'intravenous' }, { total: 40, unit: 'mg', route: 'route not recorded' }]);
});

const P = { resourceType: 'Patient', id: 'p1', identifier: [{ type: { coding: [{ code: 'MR' }] }, value: 'MRN-0001' }] };
const adm = (id, t, dose, route, status = 'completed') => ({ resourceType: 'MedicationAdministration', id, status, effectiveDateTime: t, medicationCodeableConcept: { text: 'Furosemide' }, dosage: { dose: { value: dose, unit: 'mg' }, ...(route ? { route: { text: route } } : {}) } });
const lab = (id, name, t, v) => ({ resourceType: 'Observation', id, status: 'final', code: { text: name }, effectiveDateTime: t, valueQuantity: { value: v, unit: 'u' } });
const chartRes = [P,
  adm('a0', '2100-01-01T08:00:00Z', 80, 'IV'), // > 24h before s1 -> out
  adm('a1', '2100-01-02T12:00:00Z', 40, 'IV'), adm('a2', '2100-01-02T20:00:00Z', 40, 'IV'),
  adm('a3', '2100-01-02T21:00:00Z', 20, null), adm('a4', '2100-01-02T22:00:00Z', 40, 'IV', 'not-done'),
  adm('a5', '2100-01-03T11:00:00Z', 40, 'IV'), // after s1 -> out for s1
  lab('l1', 'Creatinine', '2100-01-02T06:00:00Z', 1.1), lab('l2', 'Creatinine', '2100-01-03T06:00:00Z', 1.4),
  lab('l3', 'NTproBNP', '2100-01-01T06:00:00Z', 5000), lab('l4', 'Creatinine', '2100-01-03T12:00:00Z', 9.9)];
const rows = [
  { id: 's1', accession: 'ACC-1', started: '2100-01-03T10:00:00Z', modality: 'DX', description: 'CHEST', patient: { mrn: 'MRN-0001' } },
  { id: 's2', accession: 'ACC-2', started: '2100-01-04T10:00:00Z', modality: 'DX', description: 'CHEST', patient: { mrn: 'MRN-0001' } },
];
const reports = { s1: { status: 'final', conclusion: 'Moderate pulmonary edema. No pleural effusion.' }, s2: null };
const f = async (url, init = {}) => {
  const u = new URL(url); const ok = (b) => ({ ok: true, status: 200, text: async () => JSON.stringify(b) });
  if ((init.method || 'GET') !== 'GET') throw new Error('write attempted');
  if (u.pathname === '/fhir/R4/Patient') return ok({ entry: [{ resource: P }] });
  if (/\$everything$/.test(u.pathname)) return ok({ entry: chartRes.map((r) => ({ resource: r })) });
  if (u.pathname === '/api/pacs/worklist') return ok({ rows });
  const m = u.pathname.match(/^\/api\/pacs\/studies\/(\w+)$/); if (m) return ok({ report: reports[m[1]], addenda: [] });
  return { ok: false, status: 404, text: async () => '{}' };
};
const run = (extra = {}) => callTool('imaging.film_context', { patient: 'MRN-0001', modality: 'XR', ...extra }, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: f }).then((x) => x.result);

test('tool: window, route kept apart, not-done excluded, last lab before study, unread stated', async () => {
  const r = await run();
  assert.equal(r.listed, 2); assert.equal(r.defaults.window_hours, 24);
  const s1 = r.studies[0];
  assert.equal(s1.findings.pulmonary_edema.state, 'mentioned'); assert.equal(s1.findings.pleural_effusion.state, 'negated');
  assert.deepEqual(s1.medications_in_window.administrations.map((a) => a.id), ['MedicationAdministration/a1', 'MedicationAdministration/a2', 'MedicationAdministration/a3']);
  assert.deepEqual(s1.medications_in_window.totals, [{ total: 80, unit: 'mg', route: 'intravenous' }, { total: 20, unit: 'mg', route: 'route not recorded' }]);
  assert.equal(s1.last_labs_at_or_before.creatinine[0].id, 'Observation/l2');
  assert.equal(s1.last_labs_at_or_before['NT-proBNP'][0].value, 5000);
  assert.equal(s1.last_labs_at_or_before.BNP, 'none on record at or before this study');
  const s2 = r.studies[1];
  assert.equal(s2.report_state, 'none'); assert.equal(s2.findings.pulmonary_edema, 'not read: no signed report'); assert.match(s2.needs_read, /radiologist/);
  assert.equal(s2.last_labs_at_or_before.creatinine[0].id, 'Observation/l4');
});

test('tool: route filter counts only that route and says how many were left out; bad label rejected', async () => {
  const r = await run({ route: 'intravenous', accessions: ['ACC-1'] });
  assert.equal(r.listed, 1);
  assert.deepEqual(r.studies[0].medications_in_window.totals, [{ total: 80, unit: 'mg', route: 'intravenous' }]);
  assert.equal(r.studies[0].medications_in_window.excluded_other_or_unknown_route, 1);
  await assert.rejects(run({ findings: ['not_a_label'] }));
});
