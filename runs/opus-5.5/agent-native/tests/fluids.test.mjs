import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../../server/agent-native/index.mjs';
import { baseChart, obs, fakeFetch, ctxHeaders } from './helpers.mjs';

const fluidSpecs = [
  { resourceType: 'Specimen', id: 'SP', type: { coding: [{ code: 'Pleural' }] } },
  { resourceType: 'Specimen', id: 'SA', type: { coding: [{ code: 'Ascites' }] } },
];
const strVal = (o, s) => { delete o.valueQuantity; o.valueString = s; return o; };
const run = (res, args = {}) => callTool('labs.fluid_criteria', { patients: ['MRN-0001'], ...args }, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: fakeFetch(baseChart([...fluidSpecs, ...res])) });

test("Light's criteria: closest serum draw within window, ULN from serum LDH range", async () => {
  const out = await run([
    obs('p1', 'Total Protein, Pleural', '1', 3.6, 'g/dL', '2100-01-02T12:00:00-05:00', { specimen: 'SP' }),
    obs('p2', 'Lactate Dehydrogenase, Pleural', '2', 224, 'IU/L', '2100-01-02T12:00:00-05:00', { specimen: 'SP' }),
    obs('s1', 'Protein, Total', '3', 6.8, 'g/dL', '2100-01-02T09:00:00-05:00'),
    obs('s0', 'Protein, Total', '3', 9.9, 'g/dL', '2100-01-01T00:00:00-05:00'),
    obs('s2', 'Lactate Dehydrogenase (LD)', '4', 184, 'IU/L', '2100-01-02T09:00:00-05:00', { low: 94, high: 250 }),
  ]);
  const r = out.result.patients[0].pleural[0];
  assert.equal(r.protein_ratio, 0.53); assert.equal(r.ldh_ratio, 1.22); assert.equal(r.classification, 'exudate');
  assert.equal(r.inputs.serum_protein.id, 'Observation/s1'); assert.equal(r.inputs.serum_ldh_uln, 250);
});

test('missing serum draws -> cannot-determine with explicit missing list', async () => {
  const out = await run([
    obs('p1', 'Total Protein, Pleural', '1', 5, 'g/dL', '2100-01-02T12:00:00-05:00', { specimen: 'SP' }),
    obs('p2', 'Lactate Dehydrogenase, Pleural', '2', 344, 'IU/L', '2100-01-02T12:00:00-05:00', { specimen: 'SP' }),
    obs('s1', 'Protein, Total', '3', 6.8, 'g/dL', '2100-01-04T13:00:00-05:00'),
  ]);
  const r = out.result.patients[0].pleural[0];
  assert.equal(r.classification, 'cannot-determine');
  assert.deepEqual(r.missing, ['serum total protein within 24 h', 'serum LDH within 24 h']);
  assert.ok(out.result.patients[0].notes.some((n) => /No ascitic/.test(n)));
});

test('SAAG with censored ascitic albumin is reported as a bound', async () => {
  const out = await run([
    strVal(obs('a1', 'Albumin, Ascites', '5', null, 'g/dL', '2100-01-02T12:00:00-05:00', { specimen: 'SA' }), 'LESS THAN 1.0.'),
    obs('a2', 'Bilirubin, Total, Ascites', '6', 0.5, 'mg/dL', '2100-01-02T12:00:00-05:00', { specimen: 'SA' }),
    obs('s1', 'Albumin', '7', 3.3, 'g/dL', '2100-01-02T01:00:00-05:00'),
  ]);
  const a = out.result.patients[0].ascites[0];
  assert.equal(a.saag, 2.3); assert.equal(a.saag_bound, '>'); assert.equal(a.portal_hypertension, 'yes');
  assert.ok(a.other_tests_in_sample[0].startsWith('Bilirubin'));
});

test('unknown patient gives an error row, not an empty result', async () => {
  const out = await callTool('labs.fluid_criteria', { patients: ['MRN-9999'] }, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: fakeFetch(baseChart()) });
  assert.equal(out.result.patients[0].status, 404);
});
