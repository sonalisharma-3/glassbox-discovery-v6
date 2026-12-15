import test from 'node:test';
import assert from 'node:assert/strict';
import { runTool } from '../../server/agent-native/index.mjs';
import { fakeApi, sampleChart, lab } from './fixture.mjs';

const run = (args, api = fakeApi()) => runTool('labs.find_first_after', { mrn: 'MRN-0001', time_zone: 'UTC', ...args }, { api });

test('single test code: first after a verified administration, with gap, flag, before and following', async () => {
  const out = await run({ test: 'CODE-1', after: '2100-03-02 10:00', drug: 'drug one' });
  assert.equal(out.anchor.verified, true);
  assert.equal(out.anchor.administration.source, 'MedicationAdministration/a1');
  assert.equal(out.first_after.value, 5.1);
  assert.equal(out.first_after.time, '2100-03-02 22:31');
  assert.equal(out.first_after.minutes_after_anchor, 751);
  assert.equal(out.first_after.flag.value, 'normal');
  assert.equal(out.by_variant[0].last_before.value, 4.1);
  assert.deepEqual(out.by_variant[0].following.map((r) => r.value), [5.6]);
});

test('shared name: no silent choice; earliest and earliest-with-range both given', async () => {
  const out = await run({ test: 'Analyte A', after: '2100-03-02 10:00' });
  assert.equal(out.first_after, null);
  assert.match(out.needs_choice, /2 different tests/);
  assert.equal(out.earliest_any_variant.code, 'CODE-2');
  assert.equal(out.earliest_any_variant.flag.value, 'indeterminate');
  assert.equal(out.earliest_with_reference_range.code, 'CODE-1');
  assert.equal(out.by_variant.length, 2);
  assert.ok(out.warnings.some((w) => /has no reference range; the earliest with one/.test(w)));
  assert.equal(out.anchor.verified, null);
});

test('unverified anchor is reported, with the nearest real administrations', async () => {
  const out = await run({ test: 'CODE-1', after: '2100-03-02 11:00', drug: 'drug one' });
  assert.equal(out.anchor.verified, false);
  assert.match(out.anchor.verification, /NOT verified/);
  assert.equal(out.anchor.nearby_administrations.before.time, '2100-03-02 10:00');
  assert.equal(out.first_after.value, 5.1);
  assert.ok(out.warnings.some((w) => /not verified/.test(w)));
});

test('boundary: a result at the anchor instant counts only with at_or_after, and is called out', async () => {
  const strict = await run({ test: 'CODE-1', after: '2100-03-02 22:31' });
  assert.equal(strict.first_after.value, 5.6);
  assert.ok(strict.warnings.some((w) => /same clock minute as the anchor/.test(w)));
  const incl = await run({ test: 'CODE-1', after: '2100-03-02 22:31', boundary: 'at_or_after' });
  assert.equal(incl.first_after.value, 5.1);
});

test('within_hours, far-away result warning and empty result', async () => {
  const chart = [...sampleChart(), lab('o20', 'Analyte C', 'CODE-5', 2, '2100-03-08T00:00:00Z', { range: [1, 3] })];
  const far = await run({ test: 'Analyte C', after: '2100-03-02 10:00' }, fakeApi({ p1: chart }));
  assert.equal(far.first_after.value, 2);
  assert.ok(far.warnings.some((w) => /hours after the anchor/.test(w)));
  const near = await run({ test: 'Analyte C', after: '2100-03-02 10:00', within_hours: 24 }, fakeApi({ p1: chart }));
  assert.equal(near.first_after, null);
  assert.equal(near.if_empty.results_of_this_test_anywhere_in_record, 1);
  const none = await run({ test: 'Nothing', after: '2100-03-02 10:00' });
  assert.match(none.if_empty.hint, /No test with that name/);
});

test('drug-only anchor works only when unambiguous', async () => {
  await assert.rejects(() => run({ test: 'CODE-1', drug: 'drug one' }), /has 2 administrations/);
  const out = await run({ test: 'CODE-1', drug: 'drug two' });
  assert.equal(out.anchor.time, '2100-03-02 10:05');
  await assert.rejects(() => run({ test: 'CODE-1' }), /Give after/);
});
