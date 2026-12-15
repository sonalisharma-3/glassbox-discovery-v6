import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../../server/agent-native/index.mjs';
import { baseChart, fakeFetch, ctxHeaders } from './helpers.mjs';

const adm = (id, code, when, { route, profile, req } = {}) => ({ resourceType: 'MedicationAdministration', id, status: 'completed', medicationCodeableConcept: { coding: [{ code }] },
  effectiveDateTime: when, ...(route ? { dosage: { route: { text: route } } } : {}), ...(profile ? { meta: { profile: [profile] } } : {}), ...(req ? { request: { reference: `MedicationRequest/${req}` } } : {}) });
const res = [
  adm('m1', 'ZOSY4FPB', '2100-01-01T00:41:00-05:00', { route: 'IV' }),
  { ...adm('m2', 'x', '2100-01-01T00:47:00-05:00', { profile: 'urn:x-icu' }), medicationCodeableConcept: { text: 'Piperacillin/Tazobactam (Zosyn)' } },
  adm('m3', 'VANC1F', '2100-01-01T17:00:00-05:00', { route: 'PO' }),
  adm('m4', 'VANC1F', '2100-01-01T18:00:00-05:00', { route: 'IV' }),
  adm('m5', 'ABCD5I', '2100-01-01T19:00:00-05:00', { route: 'IV' }),
  adm('m6', 'BACTDS', '2099-12-31T00:00:00-05:00', { route: 'PO' }),
];
const run = (args) => callTool('meds.exposure_window', { patient: 'MRN-0001', ...args }, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: fakeFetch(baseChart(res)) });

test('formulary-code prefixes, route filter, duplicate-record note, unmapped codes listed', async () => {
  const r = (await run({ drugs: ['vancomycin (IV)', 'piperacillin-tazobactam', 'trimethoprim-sulfamethoxazole'], end: '2100-01-04 05:40', hours_before: 72 })).result;
  assert.equal(r.window.from, '2100-01-01 05:40');
  const pt = r.drugs.find((d) => d.drug === 'piperacillin-tazobactam');
  assert.equal(pt.first_in_window, '2100-01-01 05:41'); assert.equal(pt.count_in_window, 2);
  assert.ok(pt.notes.some((n) => /documented twice/.test(n)));
  const v = r.drugs.find((d) => d.drug === 'vancomycin (IV)');
  assert.equal(v.first_in_window, '2100-01-01 23:00'); assert.ok(v.notes.some((n) => /excluded by route/.test(n)));
  assert.equal(r.drugs.find((d) => d.drug.startsWith('trimeth')).administered_in_window, false); // only before the window
  assert.equal(r.first, 'piperacillin-tazobactam');
  assert.ok(r.notes.some((n) => /ABCD5I/.test(n)));
});

test('exclusive start drops a dose exactly at the boundary; unknown drug is flagged', async () => {
  const r = (await run({ drugs: ['piperacillin-tazobactam', 'drugname'], from: '2100-01-01 05:41', to: '2100-01-02 00:00', include_start: false })).result;
  assert.equal(r.drugs[0].first_in_window, '2100-01-01 05:47');
  assert.ok(r.drugs[1].notes.some((n) => /not in the synonym table/.test(n)));
});
