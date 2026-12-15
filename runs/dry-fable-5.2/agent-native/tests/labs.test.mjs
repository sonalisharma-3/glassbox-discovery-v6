import test from 'node:test';
import assert from 'node:assert/strict';
import { runTool } from '../../server/agent-native/index.mjs';
import { flagOf, labRow, matchesTest } from '../../server/agent-native/lib/labs.mjs';
import { fakeApi, lab } from './fixture.mjs';

const run = (args, api = fakeApi()) => runTool('labs.find_values', { mrn: 'MRN-0001', time_zone: 'UTC', ...args }, { api });

test('flag rule: bounds are normal, missing range is indeterminate, never normal', () => {
  assert.equal(flagOf(3.2, { low: 3.3, high: 5.1 }).value, 'low');
  assert.equal(flagOf(5.2, { low: 3.3, high: 5.1 }).value, 'high');
  assert.equal(flagOf(5.1, { low: 3.3, high: 5.1 }).value, 'normal');
  assert.match(flagOf(5.1, { low: 3.3, high: 5.1 }).basis, /equals a bound/);
  assert.equal(flagOf(300, null).value, 'indeterminate');
  assert.equal(flagOf(null, { low: 1, high: 2 }).value, 'indeterminate');
  assert.equal(flagOf(1, { low: null, high: 2 }).value, 'normal');
  assert.match(flagOf(2.9, { low: 1.6, high: 2.6 }, 'L').disagreement, /differs/);
  assert.match(flagOf(1, { low: 0, high: 2 }).stored_interpretation_note, /not documented/);
});

test('labRow keeps provenance, raw time and the result\'s own range', () => {
  const r = labRow(lab('o9', 'Analyte Z', 'CODE-9', 7, '2100-05-05T10:00:00-04:00', { range: [1, 5], issued: '2100-05-05T11:30:00-04:00' }), 'UTC');
  assert.equal(r.source, 'Observation/o9');
  assert.equal(r.time, '2100-05-05 14:00');
  assert.equal(r.time_raw, '2100-05-05T10:00:00-04:00');
  assert.equal(r.issued, '2100-05-05 15:30');
  assert.equal(r.flag.value, 'high');
  assert.equal(r.reference_range.source, 'Observation.referenceRange[0] of this result');
  assert.ok(matchesTest(r, 'analyte z') && matchesTest(r, 'CODE-9') && !matchesTest(r, 'analyte') && matchesTest(r, 'analyte', 'contains'));
});

test('exact time: one result, right value, unit, flag; vital signs are not labs', async () => {
  const out = await run({ test: 'Analyte B', at: '2100-03-02 22:31' });
  assert.equal(out.matched, 1);
  assert.equal(out.results[0].value, 1.2);
  assert.equal(out.results[0].flag.value, 'low');
  assert.equal(out.results[0].flag.stored_interpretation.code, 'L');
  assert.equal(out.results[0].source, 'Observation/o5');
  assert.deepEqual(out.results[0].encounters_at_time.map((e) => e.encounter), ['Encounter/e2']);
  const all = await run({});
  assert.equal(all.matched, 7);
});

test('same name, different tests: both variants reported, kept apart, no silent choice', async () => {
  const out = await run({ test: 'Analyte A', from: '2100-03-02', to: '2100-03-02' });
  assert.equal(out.matched, 3);
  assert.equal(out.variants.length, 2);
  assert.ok(out.warnings.some((w) => /2 different tests/.test(w) && /NO reference range/.test(w)));
  assert.equal(out.results.find((r) => r.code === 'CODE-2').flag.value, 'indeterminate');
  assert.equal(out.results.find((r) => r.code === 'CODE-2').specimen_type, 'Urine');
  assert.equal(out.results.find((r) => r.code === 'CODE-1').specimen_type, null);
  assert.deepEqual(out.variants.find((v) => v.code === 'CODE-2').specimen_types, ['Urine']);
  assert.equal(out.variants.find((v) => v.code === 'CODE-1').specimen_types, 'not documented');
  assert.ok(out.warnings.some((w) => /indeterminate/.test(w)));
  const one = await run({ test: 'CODE-1', from: '2100-03-02', to: '2100-03-02' });
  assert.deepEqual(one.results.map((r) => r.value), [4.1, 5.1]);
  assert.equal(one.results[1].flag.value, 'normal'); // on the bound
});

test('exact name does not swallow longer names; contains does', async () => {
  assert.equal((await run({ test: 'Analyte A' })).variants.some((v) => v.code === 'CODE-4'), false);
  assert.equal((await run({ test: 'Analyte A', match: 'contains' })).variants.some((v) => v.code === 'CODE-4'), true);
});

test('no result at the minute: empty, with nearest shown as not-a-match', async () => {
  const out = await run({ test: 'CODE-1', at: '2100-03-02 12:00' });
  assert.equal(out.matched, 0);
  assert.equal(out.nearest.before.value, 4.1);
  assert.equal(out.nearest.after.value, 5.1);
  assert.match(out.nearest.note, /NOT matches/);
  assert.equal(out.if_empty.results_of_this_test_anywhere_in_record, 3);
});

test('unknown test: empty result explains where it looked and suggests names', async () => {
  const out = await run({ test: 'Analyte' });
  assert.equal(out.matched, 0);
  assert.match(out.if_empty.searched, /7 laboratory results/);
  assert.ok(out.if_empty.similar_test_names.length >= 2);
});

test('flag filter, order, limit and time zone are honoured and echoed', async () => {
  const hi = await run({ flag: 'abnormal' });
  assert.deepEqual(hi.results.map((r) => r.source).sort(), ['Observation/o3', 'Observation/o5']);
  const newest = await run({ test: 'CODE-1', order: 'newest_first', limit: 1 });
  assert.equal(newest.results[0].value, 5.6);
  assert.match(newest.truncated, /1 of 3/);
  const tz = await runTool('labs.find_values', { mrn: 'MRN-0001', test: 'Analyte B', at: '2100-03-02 17:31', time_zone: 'America/New_York' }, { api: fakeApi() });
  assert.equal(tz.matched, 1);
  assert.equal(tz.results[0].time, '2100-03-02 17:31');
  assert.equal(tz.time_zone.used, 'America/New_York');
  await assert.rejects(() => run({ flag: 'weird' }), /flag must be one of/);
  await assert.rejects(() => run({ from: '2100-03-05', to: '2100-03-01' }), /before/);
});

test('text result is returned with value_text and an indeterminate flag', async () => {
  const out = await run({ test: 'Analyte B', from: '2100-03-04' });
  assert.equal(out.results[0].value, null);
  assert.equal(out.results[0].value_text, 'NEG');
  assert.equal(out.results[0].flag.value, 'indeterminate');
});

test('a platform refusal surfaces as an error', async () => {
  await assert.rejects(() => run({ test: 'x' }, fakeApi(undefined, { deny: 403 })), (e) => e.status === 403);
});

test('default zone is UTC and is stated; a time that only matches in another zone yields a hint, not a silent switch', async () => {
  const out = await runTool('labs.find_values', { mrn: 'MRN-0001', test: 'Analyte B', at: '2100-03-02 22:31' }, { api: fakeApi() });
  assert.equal(out.time_zone.used, 'UTC');
  assert.match(out.time_zone.why, /default UTC/);
  const charts = { p1: [...(await import('./fixture.mjs')).sampleChart(), lab('oz', 'Analyte Q', 'CODE-Q', 2, '2100-06-01T08:00:00-04:00', { range: [1, 3] })] };
  const miss = await runTool('labs.find_values', { mrn: 'MRN-0001', test: 'Analyte Q', at: '2100-06-01 08:00' }, { api: fakeApi(charts) });
  assert.equal(miss.matched, 0);
  assert.ok(miss.time_zone_hints.some((h) => /stored offset -04:00/.test(h.zone) && h.matches === 1));
  assert.ok(miss.warnings.some((w) => /Nothing was switched/.test(w)));
});
