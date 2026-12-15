import { resolvePatient, identityEcho } from '../lib/chart.mjs';
import { PATIENT_INPUTS, COMMON_INPUTS, zoneChoice, oneOf } from '../lib/common.mjs';
import { parseInputTime, sameMinute, fmt, zoneHints } from '../lib/time.mjs';
import { matchesTest, testVariants, ambiguityWarning, publicRow, suggestTests, FLAG_RULE } from '../lib/labs.mjs';
import { matchesDrug, publicAdmin, drugLabels } from '../lib/meds.mjs';
import { patientRows, spanOf } from '../lib/rows.mjs';

const hasRange = (r) => r.reference_range.low != null || r.reference_range.high != null;
const gap = (r, anchor) => (r?.time_ms != null ? Math.round((r.time_ms - anchor) / 60000) : null);

export default {
  name: 'labs.find_first_after',
  title: 'First result of a test after an event (a time, or a verified drug administration), with what came before and next',
  readOnly: true,
  description: 'Answers "what was the first <test> after <event>". The event is a clock time, optionally with a drug: when a drug is given the tool checks the administration record for that drug at that minute and reports whether the anchor is verified. It then returns, for each distinct test code that matches the name, the first result after the anchor, the last one before it and the next few, each with unit, time, reference range, computed flag, minutes from the anchor and source record. If the name covers several different tests it does not pick one: it shows each and says which have a reference range.',
  friction: 'F4 (labs and administrations on separate paged tabs; anchor remembered by hand), F2 (same-day results distinguishable only by previewing each), F6 (same-named tests), F3 (flag by hand).',
  inputSchema: {
    type: 'object',
    properties: {
      ...PATIENT_INPUTS,
      test: { type: 'string', description: 'Test name as the record labels it, or its code.' },
      match: { type: 'string', enum: ['exact', 'contains'], default: 'exact', description: 'How the test name is matched.' },
      after: { type: 'string', description: 'Anchor clock time "YYYY-MM-DD HH:MM". Required unless drug identifies exactly one administration.' },
      drug: { type: 'string', description: 'Optional drug text. With after: verifies that an administration of this drug is charted at that minute. Without after: used as the anchor only if the record has exactly one such administration.' },
      boundary: { type: 'string', enum: ['strictly_after', 'at_or_after'], default: 'strictly_after', description: 'Whether a result at exactly the anchor instant counts.' },
      within_hours: { type: 'number', description: 'Optional: only accept a result within this many hours after the anchor. Default: no limit (the gap is always reported).' },
      following: { type: 'number', default: 2, description: 'How many further results after the first to list per test code (0-10).' },
      ...COMMON_INPUTS,
    },
    required: ['test'],
    additionalProperties: false,
  },
  output: 'patient; time_zone; anchor {time, source, verified, verification, administration?, nearby_administrations?}; first_after (the single answer when exactly one test code matches, else null with needs_choice); earliest_any_variant; earliest_with_reference_range; by_variant[] {test, code, specimen_types, with_reference_range, first_after, minutes_after_anchor, last_before, following[]}; warnings[]; if_empty; choices.',
  example: { mrn: 'MRN-0001', test: 'Test Name', after: 'YYYY-MM-DD HH:MM', drug: 'Drug Name' },
  async handler(args, ctx) {
    const zone = zoneChoice(args.time_zone);
    if (!args.test) throw Object.assign(new Error('test is required'), { status: 400 });
    const mode = oneOf(args.match, ['exact', 'contains'], 'match', 'exact');
    const boundary = oneOf(args.boundary, ['strictly_after', 'at_or_after'], 'boundary', 'strictly_after');
    const following = Math.max(0, Math.min(10, Number(args.following ?? 2) || 0));
    const within = args.within_hours == null ? null : Number(args.within_hours);
    if (within != null && !(within > 0)) throw Object.assign(new Error('within_hours must be a positive number'), { status: 400 });
    let anchorMs = parseInputTime(args.after, zone.used, 'after');
    const patient = await resolvePatient(ctx.api, args);
    const data = await patientRows(ctx, patient, zone.used);
    const warnings = [];

    // 1. The anchor.
    const anchor = { time: null, source: null, verified: null, verification: null };
    const drugRows = args.drug ? data.admins.filter((r) => matchesDrug(r, args.drug, 'contains')) : [];
    if (anchorMs == null) {
      if (!args.drug) throw Object.assign(new Error('Give after (a clock time), or drug when the record has exactly one administration of it.'), { status: 400 });
      if (drugRows.length !== 1) {
        throw Object.assign(new Error(`Cannot anchor on "${args.drug}" alone: the record has ${drugRows.length} administrations matching it${drugRows.length ? ` (${drugRows.slice(0, 8).map((r) => r.time).join(', ')}${drugRows.length > 8 ? ', ...' : ''})` : ''}. Pass after=<time> to say which one; use meds.find_administrations to list them.`), { status: drugRows.length ? 409 : 404 });
      }
      anchorMs = drugRows[0].time_ms; anchor.source = 'the only administration of this drug in the record'; anchor.verified = true; anchor.verification = `exactly one administration matches "${args.drug}"`; anchor.administration = publicAdmin(drugRows[0]);
    } else if (args.drug) {
      const same = drugRows.filter((r) => sameMinute(r.time_ms, anchorMs));
      anchor.source = 'after argument';
      if (same.length) {
        anchor.verified = true; anchor.verification = `${same.length} administration record(s) of a drug matching "${args.drug}" are charted at this minute`; anchor.administration = publicAdmin(same[0]);
        if (same.length > 1) anchor.other_administrations_same_minute = same.slice(1).map(publicAdmin);
        if (same.some((r) => !['completed', 'in-progress'].includes(r.status))) warnings.push('The anchoring administration has a status other than completed/in-progress; see anchor.administration.status.');
      } else {
        anchor.verified = false;
        const before = [...drugRows].reverse().find((r) => r.time_ms < anchorMs); const next = drugRows.find((r) => r.time_ms > anchorMs);
        anchor.verification = `NOT verified: no administration matching "${args.drug}" is charted at this minute (${drugRows.length} such administrations exist in the record). The time you gave is still used as the anchor.`;
        anchor.nearby_administrations = { before: before ? publicAdmin(before) : null, after: next ? publicAdmin(next) : null };
        if (!drugRows.length) anchor.drug_labels_near_anchor = drugLabels(data.admins.filter((r) => r.time_ms != null && Math.abs(r.time_ms - anchorMs) <= 12 * 3600000), 20);
        const hints = zoneHints(args.after, zone.used, drugRows, (r, ms) => sameMinute(r.time_ms, ms)); if (hints.length) anchor.time_zone_hints = hints;
        warnings.push(`Anchor not verified against the administration record for "${args.drug}". See anchor.verification.`);
      }
    } else { anchor.source = 'after argument'; anchor.verified = null; anchor.verification = 'not checked: no drug given, the time is taken as stated'; }
    anchor.time = fmt(anchorMs, zone.used);

    // 2. The results, kept apart by test code.
    const byTest = data.labs.filter((r) => matchesTest(r, args.test, mode) && r.time_ms != null);
    const isAfter = (r) => (boundary === 'at_or_after' ? r.time_ms >= anchorMs : r.time_ms > anchorMs) && (within == null || r.time_ms - anchorMs <= within * 3600000);
    const variants = testVariants(byTest);
    const amb = ambiguityWarning(variants, args.test); if (amb) warnings.push(amb);
    const tidy = (r) => (r ? { ...publicRow(r), minutes_after_anchor: gap(r, anchorMs) } : null);
    const by = variants.map((v) => {
      const rows = byTest.filter((r) => r.code === v.code && r.test === v.test);
      const afterRows = rows.filter(isAfter);
      const before = [...rows].reverse().find((r) => r.time_ms < anchorMs || (boundary === 'strictly_after' && r.time_ms === anchorMs));
      return { test: v.test, code: v.code, specimen_types: v.specimen_types, with_reference_range: v.with_reference_range > 0, results_in_record: v.count, first_after: tidy(afterRows[0]), minutes_after_anchor: gap(afterRows[0], anchorMs), last_before: tidy(before), following: afterRows.slice(1, 1 + following).map(tidy), _first: afterRows[0] || null };
    });
    const firsts = by.map((b) => b._first).filter(Boolean).sort((a, b) => a.time_ms - b.time_ms);
    const earliest = firsts[0] || null; const earliestRanged = firsts.find(hasRange) || null;
    const sameMin = byTest.filter((r) => sameMinute(r.time_ms, anchorMs));
    if (sameMin.length) warnings.push(`${sameMin.length} result(s) of this test are timed in the same clock minute as the anchor (${sameMin.map((r) => `${r.value ?? r.value_text} at ${r.time}`).join('; ')}). boundary=${boundary} decides whether such a result counts; with strictly_after a result at the identical instant is excluded.`);
    if (earliest && earliest.time_ms - anchorMs > 24 * 3600000) warnings.push(`The first result is ${Math.round((earliest.time_ms - anchorMs) / 3600000)} hours after the anchor. It is the next one in the record, which does not mean it was drawn because of the event. Use within_hours to require a closer result.`);
    if (earliest && earliestRanged && earliest !== earliestRanged) warnings.push(`The earliest result after the anchor (${earliest.test} code ${earliest.code}, ${earliest.time}) has no reference range; the earliest with one is code ${earliestRanged.code} at ${earliestRanged.time}. Both are returned.`);
    if (earliest && !earliestRanged) warnings.push('No matching result after the anchor has a reference range; flags are indeterminate.');
    const single = by.length === 1;
    const out = {
      patient: identityEcho(patient), time_zone: zone, anchor,
      looked_for: { test: args.test, match: mode, boundary, within_hours: within ?? '(no limit)' },
      first_after: single ? by[0].first_after : null,
      needs_choice: single ? undefined : (by.length ? `${by.length} different tests share this name; first_after is left null on purpose. Use earliest_any_variant, earliest_with_reference_range or by_variant, and say which you used.` : undefined),
      earliest_any_variant: tidy(earliest), earliest_with_reference_range: tidy(earliestRanged),
      by_variant: by.map(({ _first, ...b }) => b),
      warnings,
      choices: {
        anchor: 'the instant given in after (or the single matching administration). An administration is matched by drug text at the same clock minute; it is never moved to a nearby dose.',
        boundary: `${boundary}: compared on stored timestamps to the second. Alternative: ${boundary === 'strictly_after' ? 'at_or_after' : 'strictly_after'}.`,
        result_time: 'effectiveDateTime of the result (collection / chart time, what the GUI labels "Collected"); issued is shown on each row but not used for ordering.',
        which_test: 'results are grouped by test code; a name shared by several codes is never collapsed.',
        flag_rule: FLAG_RULE,
        scope: 'whole record after the anchor, across encounters, unless within_hours is set.',
      },
      provenance: { source: data.source },
    };
    if (!earliest) {
      out.if_empty = {
        searched: `${data.labs.length} laboratory results (${spanOf(data.labs).first} to ${spanOf(data.labs).last}) via ${data.source}`,
        results_of_this_test_anywhere_in_record: byTest.length,
        last_result_of_this_test: byTest.length ? byTest[byTest.length - 1].time : null,
        similar_test_names: byTest.length ? [] : suggestTests(data.labs, args.test),
        hint: byTest.length ? `The test exists (${byTest.length} results) but none ${boundary === 'at_or_after' ? 'at or ' : ''}after ${anchor.time}${within != null ? ` within ${within} h` : ''}. Check the time zone and the anchor.` : 'No test with that name or code. Try match=contains or one of similar_test_names.',
      };
    }
    return out;
  },
};
