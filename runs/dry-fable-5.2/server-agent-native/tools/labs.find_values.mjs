import { resolvePatient, identityEcho } from '../lib/chart.mjs';
import { PATIENT_INPUTS, COMMON_INPUTS, zoneChoice, windowOf, inWindow, limitOf, oneOf, encountersAt } from '../lib/common.mjs';
import { parseInputTime, sameMinute, fmt, zoneHints } from '../lib/time.mjs';
import { matchesTest, testVariants, ambiguityWarning, publicRow, suggestTests, FLAG_RULE } from '../lib/labs.mjs';
import { patientRows, spanOf } from '../lib/rows.mjs';

export default {
  name: 'labs.find_values',
  title: 'Find laboratory results by test, exact time or window, with unit, reference range, flag and source record',
  readOnly: true,
  description: 'Returns a patient\'s laboratory results filtered by test (name or code), by an exact clock minute (at) or by a window (from/to), optionally only those with a given flag. Each result has value, unit, time as the GUI shows it plus the raw stored time, the result\'s own reference range, a low/normal/high flag computed by a stated rule (indeterminate when no range), specimen, the encounters it falls in and the Observation it came from. When one name covers several different tests (for example a blood and a urine test with the same label) every variant is listed with its code and nothing is chosen silently. Covers the whole record, not just recent results.',
  friction: 'F1 (50-row paging), F2 (date-only rows), F3 (no flag; range three clicks deep), F5 (grid limited to 14 recent times), F6 (same name, different tests), F8/F9 (sort tricks, preview toggle), F10 (which time is shown), F11/F16/F18 (undefined cells, hidden duplicates, blank flag), F17 (2000-row search cap).',
  inputSchema: {
    type: 'object',
    properties: {
      ...PATIENT_INPUTS,
      test: { type: 'string', description: 'Test name as the record labels it (for example "Test Name") or its code. Omit to get every laboratory result in the window.' },
      match: { type: 'string', enum: ['exact', 'contains'], default: 'exact', description: 'exact: the whole name, ignoring case. contains: any name containing the text (wider; check the variants list).' },
      at: { type: 'string', description: 'Exact clock time "YYYY-MM-DD HH:MM": only results at that minute. If none, the nearest results before and after are shown separately as not-a-match.' },
      from: { type: 'string', description: 'Start of window, "YYYY-MM-DD" or "YYYY-MM-DD HH:MM" (inclusive).' },
      to: { type: 'string', description: 'End of window (inclusive). A date without a time covers that whole day.' },
      flag: { type: 'string', enum: ['low', 'normal', 'high', 'indeterminate', 'abnormal'], description: 'Keep only results with this computed flag. abnormal = low or high.' },
      order: { type: 'string', enum: ['oldest_first', 'newest_first'], default: 'oldest_first', description: 'Order of results.' },
      limit: { type: 'number', default: 50, description: 'Maximum results returned (1-2000). The total that matched is always reported.' },
      ...COMMON_INPUTS,
    },
    additionalProperties: false,
  },
  output: 'patient; time_zone; looked_for; matched (total); returned; variants[] (each distinct test name+code that matched: count, units, with_reference_range, first, last); warnings[]; results[] {test, code, value, value_text, unit, time, time_raw, time_field, issued, status, reference_range{low,high,unit,source}, flag{value,basis,stored_interpretation}, specimen, specimen_type, encounters_at_time[], source, version}; nearest (only when at= found nothing); if_empty (what was searched and similar test names); choices.',
  example: { mrn: 'MRN-0001', test: 'Test Name', at: 'YYYY-MM-DD HH:MM' },
  async handler(args, ctx) {
    const zone = zoneChoice(args.time_zone);
    const mode = oneOf(args.match, ['exact', 'contains'], 'match', 'exact');
    const order = oneOf(args.order, ['oldest_first', 'newest_first'], 'order', 'oldest_first');
    const flag = oneOf(args.flag, ['low', 'normal', 'high', 'indeterminate', 'abnormal'], 'flag', null);
    const limit = limitOf(args);
    const at = parseInputTime(args.at, zone.used, 'at');
    const win = windowOf(args, zone.used);
    const patient = await resolvePatient(ctx.api, args);
    const data = await patientRows(ctx, patient, zone.used);

    const byTest = data.labs.filter((r) => matchesTest(r, args.test, mode));
    let hits = byTest.filter((r) => (at != null ? sameMinute(r.time_ms, at) : inWindow(r.time_ms, win) || (r.time_ms == null && win.from == null && win.to == null)));
    if (flag) hits = hits.filter((r) => (flag === 'abnormal' ? ['low', 'high'].includes(r.flag.value) : r.flag.value === flag));
    const variants = testVariants(hits.length ? hits : byTest);
    const warnings = [];
    if (args.test) { const w = ambiguityWarning(testVariants(byTest), args.test); if (w) warnings.push(w); }
    const undated = byTest.filter((r) => r.time_ms == null).length;
    if (undated) warnings.push(`${undated} matching result(s) have no clinical time and cannot be placed in a window.`);
    const noRange = hits.filter((r) => r.flag.value === 'indeterminate').length;
    if (noRange) warnings.push(`${noRange} of ${hits.length} result(s) have flag "indeterminate" (no numeric value or no reference range on the result). This is missing information, not a normal result.`);
    const dup = new Map(); for (const r of hits) { const k = `${r.code}|${r.time_ms}`; dup.set(k, (dup.get(k) || 0) + 1); }
    const dups = [...dup.values()].filter((n) => n > 1).length;
    if (dups) warnings.push(`${dups} time(s) carry more than one result of the same test code (repeats or corrections). All are returned; the GUI grid shows only one of them.`);
    if (data.labs_excluded) warnings.push(`${data.labs_excluded} laboratory record(s) with status cancelled or entered-in-error were left out, as the GUI does.`);

    const ordered = order === 'newest_first' ? [...hits].reverse() : hits;
    const results = ordered.slice(0, limit).map((r) => ({ ...publicRow(r), encounters_at_time: r.time_ms != null ? encountersAt(data.encounters, r.time_ms) : [] }));
    const out = {
      patient: identityEcho(patient), time_zone: zone,
      looked_for: { test: args.test || '(any laboratory test)', match: mode, when: at != null ? `exactly ${fmt(at, zone.used)} (same clock minute)` : win.text, flag: flag || '(any)' },
      matched: hits.length, returned: results.length, truncated: hits.length > results.length ? `showing ${results.length} of ${hits.length}; raise limit or narrow the window` : undefined,
      variants, warnings, results,
      choices: {
        result_time: 'time = the result\'s effectiveDateTime (specimen collection / chart time), the same field the GUI labels "Collected" and prints in its grid. When the record also has an "issued" time it is returned as issued; it is not used for matching.',
        flag_rule: FLAG_RULE,
        test_match: `${mode}; a test code always matches exactly. Different codes with the same name are never merged.`,
        scope: 'all encounters, inpatient and outpatient, whole record. Use from/to to restrict; encounters_at_time shows which stay each result falls in.',
        statuses: 'preliminary, final, amended and corrected results are included (see status on each row); cancelled and entered-in-error are excluded.',
      },
      provenance: { source: data.source, laboratory_results_in_chart: spanOf(data.labs) },
    };
    if (at != null && !hits.length && byTest.length) {
      const before = [...byTest].reverse().find((r) => r.time_ms != null && r.time_ms < at); const after = byTest.find((r) => r.time_ms != null && r.time_ms > at);
      out.nearest = { note: 'No result at that exact minute. These are the closest results of the same test; they are NOT matches.', before: before ? publicRow(before) : null, after: after ? publicRow(after) : null };
    }
    if (at != null && !hits.length) { const hints = zoneHints(args.at, zone.used, byTest, (r, ms) => sameMinute(r.time_ms, ms)); if (hints.length) { out.time_zone_hints = hints; warnings.push(`No result at that minute in ${zone.used}, but the same clock time read in another zone does match: see time_zone_hints. Nothing was switched for you.`); } }
    if (!hits.length) {
      out.if_empty = {
        searched: `${data.labs.length} laboratory results for this patient (${spanOf(data.labs).first} to ${spanOf(data.labs).last}) via ${data.source}`,
        results_of_this_test_anywhere_in_record: byTest.length,
        similar_test_names: args.test ? suggestTests(data.labs, args.test) : [],
        hint: byTest.length ? 'The test exists but not at that time/window/flag. Check the time zone and the window.' : 'No test with that name or code. Try match=contains, or one of similar_test_names.',
      };
    }
    return out;
  },
};
