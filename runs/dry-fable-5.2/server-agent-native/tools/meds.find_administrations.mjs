import { resolvePatient, identityEcho } from '../lib/chart.mjs';
import { PATIENT_INPUTS, COMMON_INPUTS, zoneChoice, windowOf, inWindow, limitOf, oneOf, encountersAt } from '../lib/common.mjs';
import { parseInputTime, sameMinute, fmt, zoneHints } from '../lib/time.mjs';
import { matchesDrug, drugLabels, publicAdmin } from '../lib/meds.mjs';
import { patientRows, spanOf } from '../lib/rows.mjs';

export default {
  name: 'meds.find_administrations',
  title: 'Find medication administrations by drug text, exact time or window, with dose, route, status and source record',
  readOnly: true,
  description: 'Returns the medication administration records of a patient (what was charted as given, not what was ordered), filtered by drug text, an exact clock minute or a window. Each row has the drug label and code as stored, time, dose, route, status and the MedicationAdministration it came from. Matching is plain text on the stored label, code, dosage line and the drug label of the linked order (ordered_as): no brand/generic or synonym guessing. The distinct drug labels present are listed so you can see how the record names things.',
  friction: 'F4 (administrations on a separate, 50-per-page, date-only tab with coded drug labels; anchor times could not be verified), F2 (date-only rows).',
  inputSchema: {
    type: 'object',
    properties: {
      ...PATIENT_INPUTS,
      drug: { type: 'string', description: 'Text to find in the stored drug label, drug code or dosage text (for example "Drug Name"). Omit for every administration in the window.' },
      match: { type: 'string', enum: ['contains', 'exact'], default: 'contains', description: 'contains: label contains the text, ignoring case. exact: whole label equal.' },
      at: { type: 'string', description: 'Exact clock time "YYYY-MM-DD HH:MM": only administrations charted at that minute.' },
      from: { type: 'string', description: 'Start of window (inclusive), "YYYY-MM-DD" or "YYYY-MM-DD HH:MM".' },
      to: { type: 'string', description: 'End of window (inclusive). A date without a time covers that whole day.' },
      only_given: { type: 'boolean', default: false, description: 'true: keep only records whose stored status is "completed" or "in-progress". Default false: everything is returned and each row says its status.' },
      order: { type: 'string', enum: ['oldest_first', 'newest_first'], default: 'oldest_first', description: 'Order of results.' },
      limit: { type: 'number', default: 50, description: 'Maximum rows returned (1-2000). The total that matched is always reported.' },
      ...COMMON_INPUTS,
    },
    additionalProperties: false,
  },
  output: 'patient; time_zone; looked_for; matched; returned; administrations[] {drug, ordered_as, drug_code, time, time_raw, end_time, dose, dose_rounded, dose_unit, rate, route, dosage_text, status, status_note, request, encounters_at_time[], source, version}; drug_labels[] (distinct labels among the matches, or in the window when nothing matched); warnings[]; if_empty; choices.',
  example: { mrn: 'MRN-0001', drug: 'Drug Name', from: 'YYYY-MM-DD', to: 'YYYY-MM-DD' },
  async handler(args, ctx) {
    const zone = zoneChoice(args.time_zone);
    const mode = oneOf(args.match, ['contains', 'exact'], 'match', 'contains');
    const order = oneOf(args.order, ['oldest_first', 'newest_first'], 'order', 'oldest_first');
    const limit = limitOf(args);
    const at = parseInputTime(args.at, zone.used, 'at');
    const win = windowOf(args, zone.used);
    const patient = await resolvePatient(ctx.api, args);
    const data = await patientRows(ctx, patient, zone.used);
    const timeOk = (r) => (at != null ? sameMinute(r.time_ms, at) : inWindow(r.time_ms, win) || (r.time_ms == null && win.from == null && win.to == null));
    const byDrug = data.admins.filter((r) => matchesDrug(r, args.drug, mode));
    let hits = byDrug.filter(timeOk);
    const notGiven = hits.filter((r) => !['completed', 'in-progress'].includes(r.status)).length;
    if (args.only_given === true) hits = hits.filter((r) => ['completed', 'in-progress'].includes(r.status));
    const warnings = [];
    if (notGiven && args.only_given !== true) warnings.push(`${notGiven} matching record(s) have a status other than completed/in-progress (see status_note). They are included; pass only_given=true to leave them out.`);
    const labels = drugLabels(hits);
    if (args.drug && labels.length > 1) warnings.push(`"${args.drug}" matched ${labels.length} different drug labels (${labels.slice(0, 6).map((l) => `${l.drug} x${l.count}`).join('; ')}). They may be different products or strengths; nothing was merged or chosen.`);
    const ordered = order === 'newest_first' ? [...hits].reverse() : hits;
    const rows = ordered.slice(0, limit).map((r) => ({ ...publicAdmin(r), encounters_at_time: r.time_ms != null ? encountersAt(data.encounters, r.time_ms) : [] }));
    const out = {
      patient: identityEcho(patient), time_zone: zone,
      looked_for: { drug: args.drug || '(any drug)', match: mode, when: at != null ? `exactly ${fmt(at, zone.used)} (same clock minute)` : win.text, only_given: args.only_given === true },
      matched: hits.length, returned: rows.length, truncated: hits.length > rows.length ? `showing ${rows.length} of ${hits.length}; raise limit or narrow the window` : undefined,
      administrations: rows, drug_labels: labels, warnings,
      choices: {
        record_type: 'MedicationAdministration only: doses charted at the bedside. Orders (MedicationRequest), dispenses and home-medication lists are not searched; a drug that was ordered but never charted will not appear here.',
        time: 'time = effectiveDateTime, or the start of effectivePeriod for infusions (end_time then gives the end).',
        drug_match: `${mode} on the stored label, code, dosage text and, when the dose is linked to an order, that order's drug label (ordered_as); case-insensitive; no synonym, brand/generic or ingredient mapping.`,
        scope: 'all encounters, whole record, unless from/to is given.',
      },
      provenance: { source: data.source, administrations_in_chart: spanOf(data.admins) },
    };
    if (!hits.length) {
      const pool = data.admins.filter(timeOk);
      const q = String(args.drug || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
      out.if_empty = {
        searched: `${data.admins.length} administration records for this patient (${spanOf(data.admins).first} to ${spanOf(data.admins).last}) via ${data.source}`,
        records_of_this_drug_anywhere_in_record: args.drug ? byDrug.length : undefined,
        labels_sharing_a_word: args.drug ? drugLabels(data.admins.filter((r) => q.some((w) => r.drug.toLowerCase().includes(w))), 10) : [],
        drug_labels_in_this_window: drugLabels(pool, 25),
        hint: byDrug.length ? 'The drug is in the record but not at that time/window. Check the time zone (see time_zone_hints) and the window.' : 'No administration label contains that text. The record may use another name (generic vs brand, abbreviation). Look at drug_labels_in_this_window; absence here does not prove the drug was not given.',
      };
      if (at != null) { const hints = zoneHints(args.at, zone.used, byDrug, (r, ms) => sameMinute(r.time_ms, ms)); if (hints.length) out.time_zone_hints = hints; }
    }
    return out;
  },
};
