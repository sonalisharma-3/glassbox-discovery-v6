import test from 'node:test';
import assert from 'node:assert/strict';
import { runTool } from '../../server/agent-native/index.mjs';
import { fakeApi } from './fixture.mjs';

test('patients.find_patient: identity, encounters as stored, overlaps called out, record spans', async () => {
  const out = await runTool('patients.find_patient', { mrn: 'mrn-0001', time_zone: 'UTC' }, { api: fakeApi() });
  assert.equal(out.patient.mrn, 'MRN-0001');
  assert.equal(out.patient.patient, 'Patient/p1');
  assert.equal(out.encounters.length, 2);
  assert.equal(out.encounters[0].class, 'EMER');
  assert.equal(out.encounters[1].length_hours, 200);
  assert.ok(out.encounter_notes.some((n) => /overlap/.test(n)));
  assert.equal(out.laboratory.count, 7);
  assert.equal(out.laboratory.first, '2100-03-02 09:10');
  assert.equal(out.time_zone.used, 'UTC');
  assert.ok(out.provenance.platform_requests.length >= 2);
});

test('patients.find_patient: unknown MRN and missing argument are explicit errors', async () => {
  await assert.rejects(() => runTool('patients.find_patient', { mrn: 'MRN-9999' }, { api: fakeApi() }), /No patient with MRN/);
  await assert.rejects(() => runTool('patients.find_patient', {}, { api: fakeApi() }), /Give mrn/);
});
