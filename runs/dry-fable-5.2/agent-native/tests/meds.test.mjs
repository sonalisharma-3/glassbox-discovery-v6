import test from 'node:test';
import assert from 'node:assert/strict';
import { runTool } from '../../server/agent-native/index.mjs';
import { adminRow, matchesDrug } from '../../server/agent-native/lib/meds.mjs';
import { fakeApi, admin } from './fixture.mjs';

const run = (args, api = fakeApi()) => runTool('meds.find_administrations', { mrn: 'MRN-0001', time_zone: 'UTC', ...args }, { api });

test('adminRow keeps drug label, dose, route, status and source', () => {
  const r = adminRow(admin('a9', 'Drug Nine 10 mg Tab', '2100-01-01T10:00:00Z', { dose: 10, route: 'PO' }), 'UTC');
  assert.equal(r.source, 'MedicationAdministration/a9');
  assert.equal(r.dose, 10); assert.equal(r.route, 'PO'); assert.equal(r.time, '2100-01-01 10:00');
  assert.ok(matchesDrug(r, 'drug nine') && !matchesDrug(r, 'drug nine', 'exact') && !matchesDrug(r, 'other'));
});

test('find by drug text and window; statuses are shown, not hidden', async () => {
  const out = await run({ drug: 'drug one' });
  assert.equal(out.matched, 2);
  assert.equal(out.administrations[0].time, '2100-03-02 10:00');
  assert.equal(out.administrations[0].dose_unit, 'mL');
  const all = await run({ from: '2100-03-02', to: '2100-03-02' });
  assert.equal(all.matched, 2);
  assert.ok(all.warnings.some((w) => /status other than completed/.test(w)));
  assert.match(all.administrations.find((a) => a.drug === 'Drug Two').status_note, /may not be a dose that was given/);
  const given = await run({ from: '2100-03-02', to: '2100-03-02', only_given: true });
  assert.equal(given.matched, 1);
});

test('exact minute and empty result with the labels that do exist', async () => {
  assert.equal((await run({ drug: 'Drug One', at: '2100-03-03 10:00' })).matched, 1);
  const none = await run({ drug: 'Brand Name', from: '2100-03-02', to: '2100-03-03' });
  assert.equal(none.matched, 0);
  assert.match(none.if_empty.hint, /does not prove the drug was not given/);
  assert.deepEqual(none.if_empty.drug_labels_in_this_window.map((l) => l.drug).sort(), ['Drug One 5% Bag', 'Drug Two']);
  assert.match(none.choices.record_type, /Orders .* are not searched/);
});

test('a coded bedside label is findable through the linked order\'s readable name, with the link shown', async () => {
  const chart = [...(await import('./fixture.mjs')).sampleChart(),
    { ...admin('a7', 'DRG7X', '2100-03-05T08:00:00Z'), request: { reference: 'MedicationRequest/r7' } },
    { resourceType: 'MedicationRequest', id: 'r7', status: 'completed', intent: 'order', subject: { reference: 'Patient/p1' }, medicationCodeableConcept: { text: 'Drug Seven (Brand)' } }];
  const out = await run({ drug: 'drug seven' }, fakeApi({ p1: chart }));
  assert.equal(out.matched, 1);
  assert.equal(out.administrations[0].drug, 'DRG7X');
  assert.equal(out.administrations[0].ordered_as, 'Drug Seven (Brand)');
  assert.equal(out.administrations[0].ordered_as_source, 'MedicationRequest/r7');
  assert.equal(out.drug_labels[0].ordered_as, 'Drug Seven (Brand)');
});
