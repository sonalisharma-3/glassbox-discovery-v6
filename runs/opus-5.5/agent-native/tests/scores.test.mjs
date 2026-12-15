import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../../server/agent-native/index.mjs';
import { baseChart, obs, fakeFetch, ctxHeaders } from './helpers.mjs';
import { ckdEpi2021 } from '../../server/agent-native/tools/scores.mjs';

const run = (name, res, args) => callTool(name, { patient: 'MRN-0001', ...args }, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: fakeFetch(baseChart(res)) });
const urine = (o) => ({ ...o, specimen: { reference: 'Specimen/S2' } });
const cond = (id, code, name, enc = 'E1') => ({ resourceType: 'Condition', id, code: { coding: [{ system: 'http://hl7.org/fhir/sid/icd-9-cm', code, display: name }] }, category: [{ text: 'Encounter Diagnosis' }], encounter: { reference: `Encounter/${enc}` } });
const enc = (id, cls, start, end, partOf) => ({ resourceType: 'Encounter', id, status: 'finished', class: { code: cls }, period: { start, end }, ...(partOf ? { partOf: { reference: `Encounter/${partOf}` } } : {}) });

test('CKD-EPI 2021 reference values', () => {
  assert.equal(Math.round(ckdEpi2021(1.0, 50, 'male')), 92);
  assert.equal(Math.round(ckdEpi2021(1.0, 50, 'female')), 69);
});

test('ckd: closest creatinine to most recent ACR within window', async () => {
  const out = await run('scores.compute', [
    urine(obs('a1', 'Albumin/Creatinine, Urine', '1', 50, 'mg/g', '2100-01-03T06:00:00-05:00')),
    obs('c1', 'Creatinine', '2', 1.0, 'mg/dL', '2100-01-03T12:00:00-05:00'),
    obs('c2', 'Creatinine', '2', 3.0, 'mg/dL', '2100-01-01T00:00:00-05:00'),
  ], { score: 'ckd' });
  const r = out.result;
  assert.equal(r.inputs.creatinine.id, 'Observation/c1'); assert.equal(r.A, 'A2'); assert.equal(r.inputs.age_at_creatinine, 100);
});

test('kdigo: admission level by default, segment on request; pre-encounter values noted', async () => {
  const res = [
    enc('ADM', 'OBSENC', '2100-01-10T00:00:00-05:00', '2100-01-20T00:00:00-05:00'),
    enc('ICU', 'ACUTE', '2100-01-14T00:00:00-05:00', '2100-01-16T00:00:00-05:00', 'ADM'),
    { resourceType: 'MedicationAdministration', id: 'M1', status: 'completed', medicationCodeableConcept: { text: 'Drug Y' }, effectiveDateTime: '2100-01-14T02:00:00-05:00', context: { reference: 'Encounter/ICU' } },
    obs('c0', 'Creatinine', '2', 1.2, 'mg/dL', '2100-01-09T00:00:00-05:00'),
    obs('c1', 'Creatinine', '2', 1.0, 'mg/dL', '2100-01-12T00:00:00-05:00'),
    obs('c2', 'Creatinine', '2', 2.1, 'mg/dL', '2100-01-15T00:00:00-05:00'),
    obs('c3', 'Creatinine', '2', 3.1, 'mg/dL', '2100-01-17T00:00:00-05:00'),
  ];
  const a = (await run('scores.compute', res, { score: 'kdigo_aki', anchor_medication: 'drug y' })).result;
  assert.equal(a.encounter.id, 'Encounter/ADM'); assert.equal(a.baseline, 1.2); assert.equal(a.stage, 2); assert.equal(a.peak, 3.1); // baseline window ends 24 h after admission start
  const s = (await run('scores.compute', res, { score: 'kdigo_aki', anchor_medication: 'drug y', encounter_level: 'segment' })).result;
  assert.equal(s.encounter.id, 'Encounter/ICU'); assert.equal(s.baseline, 1.0); assert.equal(s.stage, 2); assert.equal(s.peak, 2.1); // c3 is after the ICU segment
});

test('child_pugh: most recent admission, code proxies, near-miss diagnoses reported', async () => {
  const res = [
    enc('A1', 'EMER', '2100-02-01T00:00:00-05:00', '2100-02-03T00:00:00-05:00'),
    enc('A1ED', 'EMER', '2100-02-01T00:00:00-05:00', '2100-02-01T05:00:00-05:00', 'A1'),
    obs('b', 'Bilirubin, Total', '3', 2.5, 'mg/dL', '2100-02-02T06:00:00-05:00'),
    obs('al', 'Albumin', '4', 3.0, 'g/dL', '2100-02-02T06:00:00-05:00'),
    obs('i', 'INR(PT)', '5', 1.5, '', '2100-02-02T06:00:00-05:00'),
    cond('d1', 'CODE1', 'Other ascites'), cond('d2', 'CODE2', 'Encephalopathy, unspecified'),
  ];
  const r = (await run('scores.compute', res, { score: 'child_pugh', ascites_codes: ['CODE1'], encephalopathy_codes: ['CODE9'] })).result;
  assert.equal(r.encounter.id, 'Encounter/A1');
  assert.deepEqual(r.points, { bilirubin: 2, albumin: 2, inr: 1, ascites: 2, encephalopathy: 1 });
  assert.equal(r.total, 8); assert.equal(r.class, 'B');
  assert.ok(r.notes.some((n) => /Encephalopathy, unspecified/.test(n)));
});

test('conditions.find: code prefix and exact match, dots ignored, explicit absence', async () => {
  const res = [cond('d1', '78959', 'Other ascites'), cond('d2', 'K7031', 'Alcoholic cirrhosis with ascites')];
  const r = (await run('conditions.find', res, { codes: ['789.59', 'K70.x', 'Z99.9'] })).result;
  assert.equal(r.matched, 2); assert.deepEqual(r.by_code['Z99.9'], []);
  const none = (await run('conditions.find', res, { codes: ['Z99.x'] })).result;
  assert.ok(none.notes.some((n) => /No matching condition among 2/.test(n)));
});
