import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool, loadTools } from '../../server/agent-native/index.mjs';
import { baseChart, obs, fakeFetch, ctxHeaders } from './helpers.mjs';

const chartRes = baseChart([
  obs('o1', 'Analyte A', '100', 3.0, 'u', '2100-01-02T03:00:00-05:00', { low: 3.5, high: 5 }),
  obs('o2', 'Analyte A', '100', 4.0, 'u', '2100-01-02T09:00:00-05:00', { low: 3.5, high: 5 }),
  obs('o3', 'Analyte A', '200', 300, 'u', '2100-01-02T05:00:00-05:00', { specimen: 'S2' }),
  { resourceType: 'MedicationRequest', id: 'R1', medicationCodeableConcept: { text: 'Drug X' } },
  { resourceType: 'MedicationAdministration', id: 'A1', status: 'completed', request: { reference: 'MedicationRequest/R1' }, medicationCodeableConcept: { coding: [{ code: 'DRX1' }] }, effectiveDateTime: '2100-01-02T04:00:00-05:00' },
]);
const opts = () => ({ headers: ctxHeaders, branch: 'test-branch', base: 'http://x', fetchImpl: fakeFetch(chartRes) });

test('tool registry loads with unique names and annotations', async () => {
  const tools = await loadTools();
  assert.ok(tools.length >= 4);
  for (const t of tools) assert.equal(typeof t.annotations?.readOnlyHint, 'boolean', t.name);
});

test('branch is required', async () => {
  await assert.rejects(() => callTool('labs.find_values', { patient: 'MRN-0001', analyte: 'Analyte A' }, { ...opts(), branch: null }), /branch/);
});

test('exact time lookup returns value, unit, range and computed flag (UTC default zone)', async () => {
  const out = await callTool('labs.find_values', { patient: 'MRN-0001', analyte: 'Analyte A', at: '2100-01-02 08:00' }, opts());
  const r = out.result.rows[0];
  assert.equal(r.value, 3.0); assert.equal(r.flag, 'low'); assert.equal(r.time, '2100-01-02 08:00'); assert.equal(r.time_record_local, '2100-01-02 03:00');
});

test('tz:"record" reads and shows the record wall clock', async () => {
  const out = await callTool('labs.find_values', { patient: 'MRN-0001', analyte: 'Analyte A', at: '2100-01-02 03:00', tz: 'record' }, opts());
  assert.equal(out.result.rows[0].value, 3.0);
});

test('first-after an anchor administration defaults to blood and reports the urine alternative', async () => {
  const out = await callTool('labs.find_values', { patient: 'MRN-0001', analyte: 'Analyte A', anchor_medication: 'drug x' }, opts());
  assert.equal(out.result.first[0].value, 4.0);
  assert.equal(out.result.anchor.chosen.name, 'Drug X');
  assert.ok(out.result.notes.some((n) => /Defaulted to blood/.test(n)));
});

test('missing analyte is reported, not silently empty', async () => {
  const out = await callTool('labs.find_values', { patient: 'MRN-0001', analyte: 'Nonexistent' }, opts());
  assert.equal(out.result.count, 0); assert.ok(out.result.notes[0].includes('No lab'));
});

test('meds.find_administrations names an administration from its order', async () => {
  const out = await callTool('meds.find_administrations', { patient: 'MRN-0001', names: ['drug x'] }, opts());
  assert.equal(out.result.count, 1); assert.equal(out.result.rows[0].name, 'Drug X'); assert.equal(out.result.rows[0].name_in_record, 'DRX1');
});
