import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../../server/agent-native/index.mjs';
import { dotted, rollUp } from '../../server/agent-native/tools/coding_encounters.mjs';
import { ctxHeaders } from './helpers.mjs';

test('dotted forms per system; rollUp separates mapped, unmapped and no-mapping', () => {
  assert.equal(dotted('ICD-10', 'X0012'), 'X00.12'); assert.equal(dotted('ICD-9', '12345'), '123.45'); assert.equal(dotted('ICD-9', 'V0800'), 'V08.00');
  const r = rollUp([{ system: 'ICD-10', code: 'X001', dotted: 'X00.1' }, { system: 'ICD-10', code: 'Y001', dotted: 'Y00.1' }, { system: 'ICD-9', code: '1234', dotted: '123.4' }],
    (k) => (k.system !== 'ICD-10' ? null : k.code === 'X001' ? [{ category: 'CAT-1' }] : []));
  assert.deepEqual(r.categories, [{ category: 'CAT-1', model: null, codes: ['X00.1'] }]);
  assert.equal(r.unmapped[0].dotted, 'Y00.1'); assert.equal(r.no_mapping[0].system, 'ICD-9');
});

const PID = 'p1';
const res = [
  { resourceType: 'Patient', id: PID, identifier: [{ type: { coding: [{ code: 'MR' }] }, value: 'MRN-0001' }] },
  { resourceType: 'Encounter', id: 'e1', class: { code: 'EMER' }, period: { start: '2100-03-01T10:00:00-05:00' } },
  { resourceType: 'Encounter', id: 'e2', class: { code: 'AMB' }, period: { start: '2101-01-02T10:00:00-05:00' } },
  { resourceType: 'Condition', id: 'c1', encounter: { reference: 'Encounter/e1' }, code: { coding: [{ system: 'http://hl7.org/fhir/sid/icd-10-cm', code: 'X001', display: 'Example one' }] } },
  { resourceType: 'Condition', id: 'c2', encounter: { reference: 'Encounter/e1' }, code: { coding: [{ system: 'http://hl7.org/fhir/sid/icd-9-cm', code: '1234', display: 'Old code' }] } },
  { resourceType: 'Condition', id: 'c3', encounter: { reference: 'Encounter/e2' }, code: { coding: [{ system: 'http://hl7.org/fhir/sid/icd-10-cm', code: 'Z009', display: 'Next year' }] } },
];
const mk = (loaded) => async (url, init = {}) => {
  const u = new URL(url); const ok = (b) => ({ ok: true, status: 200, text: async () => JSON.stringify(b) });
  if ((init.method || 'GET') !== 'GET') throw new Error('write attempted');
  if (u.pathname.endsWith('/$everything')) return ok({ entry: res.map((r) => ({ resource: r })) });
  if (u.pathname === '/fhir/R4/Patient') return ok({ entry: [{ resource: res[0] }] });
  if (u.pathname === '/fhir/R4/ConceptMap/$translate') return ok(loaded && u.searchParams.get('code') === 'X001'
    ? { parameter: [{ name: 'result', valueBoolean: true }, { name: 'match', part: [{ name: 'equivalence', valueCode: 'wider' }, { name: 'concept', valueCoding: { system: 'http://terminology.hl7.org/CodeSystem/cmshcc-M1', code: 'CAT-9' } }] }] }
    : { parameter: [{ name: 'result', valueBoolean: false }, { name: 'message', valueString: 'No mapping loaded for this code' }] });
  return { ok: false, status: 404, text: async () => '{}' };
};
test('tool: year filter, ICD-9 kept apart, platform map missing is stated, caller table works', async () => {
  const call = (a, loaded = false) => callTool('coding.diagnoses_by_encounter', a, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: mk(loaded) }).then((x) => x.result);
  const r = await call({ patient: 'MRN-0001', year: 2100 });
  assert.equal(r.encounter_count, 1); assert.equal(r.distinct_codes.length, 2);
  assert.deepEqual(r.categories, []); assert.match(r.notes[0], /No mapping loaded/); assert.deepEqual(r.no_mapping, ['ICD-10 X00.1', 'ICD-9 123.4']);
  const r2 = await call({ patient: 'MRN-0001', year: 2100 }, true);
  assert.deepEqual(r2.categories, [{ category: 'CAT-9', model: 'M1', codes: ['X00.1'] }]);
  const r3 = await call({ patient: 'MRN-0001', year: 2100, mapping_table: { 'X00.1': ['CAT-2'] } });
  assert.equal(r3.defaults.map, 'caller table'); assert.equal(r3.categories[0].category, 'CAT-2');
  await assert.rejects(call({ patient: 'MRN-0001' }));
});
