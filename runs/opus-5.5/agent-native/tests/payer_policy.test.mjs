import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../../server/agent-native/index.mjs';
import { windowFromText, pickLatest, tsatFrom } from '../../server/agent-native/tools/payer_policy.mjs';
import { ctxHeaders, baseChart, obs, fakeFetch, PID } from './helpers.mjs';

const POLICY = { id: 'POL-1', version: '1', title: 'Placeholder policy', usable: true, source: 'test', appliesTo: [{ code: 'CPT-CODE' }], criteria: [
  { id: 'dx', text: 'Condition X is diagnosed', evidence: { kind: 'diagnosis', codes: ['N18'] } },
  { id: 'a', text: 'Analyte A below 10 within the last 30 days', evidence: { kind: 'value', code: 'A1', op: '<', threshold: 10 } },
  { id: 'ferritin', text: 'Ferritin at least 100', evidence: { kind: 'value', code: 'F1', op: '>=', threshold: 100 } },
  { id: 'tsat', text: 'Transferrin saturation at least 20% on the same draw as the ferritin', evidence: { kind: 'answer' } },
  { id: 'bp', text: 'No uncontrolled hypertension documented', evidence: { kind: 'answer' } },
] };
const chartRes = baseChart([
  { resourceType: 'Condition', id: 'C1', code: { coding: [{ system: 'http://hl7.org/fhir/sid/icd-10-cm', code: 'N18.3', display: 'CKD 3' }] }, subject: { reference: `Patient/${PID}` } },
  { resourceType: 'Condition', id: 'C2', code: { coding: [{ system: 'http://hl7.org/fhir/sid/icd-10-cm', code: 'I10', display: 'Essential hypertension' }] }, subject: { reference: `Patient/${PID}` } },
  obs('o1', 'Analyte A', 'A1', 12, 'g/dL', '2100-01-01T08:00:00Z'), // outside 30-day window
  obs('o2', 'Analyte A', 'A1', 8, 'g/dL', '2100-02-20T08:00:00Z'),
  obs('o3', 'Analyte A', 'A1', 11, 'g/dL', '2100-03-05T08:00:00Z'), // after as_of
  obs('o4', 'Ferritin', 'F1', 300, 'ng/mL', '2100-02-25T08:00:00Z', { specimen: 'S1' }),
  obs('o5', 'Iron', 'I1', 50, 'ug/dL', '2100-02-25T08:00:00Z', { specimen: 'S1' }),
  { resourceType: 'Observation', id: 'v1', status: 'final', category: [{ coding: [{ code: 'vital-signs' }] }], code: { coding: [{ code: '8480-6', display: 'Systolic blood pressure' }] }, valueQuantity: { value: 150, unit: 'mmHg' }, effectiveDateTime: '2100-02-28T08:00:00Z', subject: { reference: `Patient/${PID}` } },
  { resourceType: 'Observation', id: 'v2', status: 'final', category: [{ coding: [{ code: 'vital-signs' }] }], code: { coding: [{ code: '8480-6', display: 'Systolic blood pressure' }] }, valueQuantity: { value: 120, unit: 'mmHg' }, effectiveDateTime: '2100-03-02T08:00:00Z', subject: { reference: `Patient/${PID}` } },
  obs('o6', 'Iron Binding Capacity, Total (TIBC)', 'T1', 200, 'ug/dL', '2100-02-25T08:00:00Z', { specimen: 'S1' }),
]);
const wrap = (writes) => { const base = fakeFetch(chartRes, { writes }); return async (url, init = {}) => {
  const u = new URL(url); if (init.method && init.method !== 'GET') writes.push(u.pathname); const ok = (b) => ({ ok: true, status: 200, text: async () => JSON.stringify(b) });
  if (u.pathname === '/api/ins/policies') return ok([POLICY]);
  if (u.pathname === '/api/ins/auth/need') return ok({ needed: true, why: 'On the list', plan: 'P1', planName: 'Plan P', policy: { id: 'POL-1' } });
  return base(url, init); }; };

test('helpers: window from text, latest pick, tsat on same draw', () => {
  assert.deepEqual(windowFromText('below 10 within the last 30 days'), { days: 30, phrase: 'within the last 30 days' });
  assert.equal(windowFromText('at least 100'), null);
  const rows = [{ value: 1, _ms: 10 }, { value: 2, _ms: 20 }, { value: 3, _ms: 30 }];
  const pk = pickLatest(rows, 25, null); assert.equal(pk.chosen.value, 2); assert.equal(pk.later_excluded, 1);
  const t = tsatFrom([{ name: 'Iron', value: 56, unit: 'u', _ms: 5, specimen_ref: 'S' }, { name: 'TIBC', value: 137, unit: 'u', _ms: 5, specimen_ref: 'S' }], { _ms: 5, specimen_ref: 'S' }, 10);
  assert.equal(t.value, 40.9); assert.equal(t.same_draw_as_anchor, true);
  assert.match(tsatFrom([], null, 10).note, /not computable/);
});

test('policy check: windows, later results excluded, judgement criteria not answered, missing BP reported, no writes', async () => {
  const writes = [];
  const r = (await callTool('payer.policy_check', { patient: 'MRN-0001', service_code: 'CPT-CODE', as_of: '2100-03-01' }, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: wrap(writes) })).result;
  assert.equal(r.authorization_needed, true);
  const by = Object.fromEntries(r.criteria.map((k) => [k.id, k]));
  assert.equal(by.dx.status, 'met');
  assert.equal(by.a.status, 'met'); assert.equal(by.a.value, 8); assert.equal(by.a.observation, 'Observation/o2');
  assert.ok(by.a.notes.some((n) => /1 result\(s\) after/.test(n))); assert.ok(by.a.notes.some((n) => /outside the 30-day window/.test(n)));
  assert.equal(by.ferritin.status, 'met');
  assert.equal(by.tsat.status, 'needs_person'); assert.equal(by.tsat.related_evidence.computed.value, 25); assert.equal(by.tsat.related_evidence.computed.meets_stated_threshold, true);
  assert.equal(by.bp.status, 'needs_person'); assert.match(by.bp.related_evidence.blood_pressure_note, /1 reading/);
  assert.deepEqual(by.bp.related_evidence.blood_pressure_summary.systolic, { n: 1, min: 150, max: 150, at_or_above_threshold: 1 });
  assert.equal(by.bp.related_evidence.hypertension_conditions.length, 1);
  assert.match(r.attach_note, /No signed notes/);
  assert.ok(r.supporting_observations.includes('Observation/o5'));
  // the only POST is the need calculation; nothing is submitted or attached
  assert.deepEqual(writes, ['/api/ins/auth/need']);
});

test('policy check: no BP readings is reported as not documented', async () => {
  const res = chartRes.filter((r) => !String(r.id).startsWith('v'));
  const f = async (url, init = {}) => { const u = new URL(url); const ok = (b) => ({ ok: true, status: 200, text: async () => JSON.stringify(b) });
    if (u.pathname === '/api/ins/policies') return ok([POLICY]); if (u.pathname === '/api/ins/auth/need') return { ok: false, status: 403, text: async () => JSON.stringify({ error: 'not for this role' }) };
    return fakeFetch(res)(url, init); };
  const r = (await callTool('payer.policy_check', { patient: 'MRN-0001', service_code: 'CPT-CODE', as_of: '2100-03-01' }, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: f })).result;
  const bp = r.criteria.find((k) => k.id === 'bp');
  assert.match(bp.related_evidence.blood_pressure_note, /NO blood-pressure readings/);
  assert.equal(r.authorization_needed, null); assert.ok(r.caveats.some((c) => /403/.test(c)));
});

test('policy check: missing CrCl inputs, platelet, conditions -> not_documented and labs_to_order', async () => {
  const pol = { id: 'POL-2', version: '1', title: 'x', usable: true, appliesTo: [{ code: 'RX-CODE' }], criteria: [
    { id: 'crcl', text: 'Creatinine clearance (Cockcroft-Gault) of 25 mL/min or more, using a creatinine from the last 30 days and a documented weight', evidence: { kind: 'answer' } },
    { id: 'plt', text: 'Platelet count of 50 or more within the last 30 days', evidence: { kind: 'value', code: 'P1', op: '>=', threshold: 50 } },
    { id: 'liver', text: 'No Child-Pugh class C cirrhosis', evidence: { kind: 'answer' } } ] };
  const f = async (url, init = {}) => { const u = new URL(url); const ok = (b) => ({ ok: true, status: 200, text: async () => JSON.stringify(b) });
    if (u.pathname === '/api/ins/policies') return ok([pol]); if (u.pathname === '/api/ins/auth/need') return ok({ needed: true, policy: { id: 'POL-2' } });
    return fakeFetch(baseChart())(url, init); };
  const r = (await callTool('payer.policy_check', { patient: 'MRN-0001', service_code: 'RX-CODE', as_of: '2100-03-01' }, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: f })).result;
  const nd = r.not_documented.join(' | ');
  assert.match(nd, /serum creatinine within 30 days, body weight/); assert.match(nd, /plt: .* not documented/); assert.match(nd, /liver disease \/ cirrhosis — not documented/);
  assert.deepEqual(r.labs_to_order.map((x) => x.test).sort(), ['Creatinine (serum)', 'Platelet count']);
});
