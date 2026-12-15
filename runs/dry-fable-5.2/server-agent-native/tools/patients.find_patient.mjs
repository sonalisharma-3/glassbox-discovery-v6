import { resolvePatient, loadChart, identityEcho } from '../lib/chart.mjs';
import { PATIENT_INPUTS, COMMON_INPUTS, zoneChoice, encounterRow, publicEnc } from '../lib/common.mjs';
import { toMs, fmt } from '../lib/time.mjs';
import { isLab, clinicalTime } from '../lib/labs.mjs';
import { adminTime } from '../lib/meds.mjs';

const timeOf = (r) => (r.resourceType === 'Observation' ? clinicalTime(r).raw : r.resourceType === 'MedicationAdministration' ? adminTime(r).raw
  : r.effectiveDateTime || r.authoredOn || r.date || r.period?.start || r.recordedDate || r.occurrenceDateTime || r.onsetDateTime || null);

export default {
  name: 'patients.find_patient',
  title: 'Resolve an MRN and size up the chart: encounters and what kinds of records exist, over which dates',
  readOnly: true,
  description: 'Finds one patient by exact MRN (or id) and returns identity, every encounter with its class and dates exactly as stored, and a count of records by type with the first and last clinical date of each. Use it to learn which stay a date falls in and how much data there is before asking detailed questions.',
  friction: 'F19 (the open-chart sequence repeated per patient), F14 (encounter labels and dates had to be read off a paged list), F13 (misleading activity counter): one call gives the shape of the chart.',
  inputSchema: { type: 'object', properties: { ...PATIENT_INPUTS, ...COMMON_INPUTS }, additionalProperties: false },
  output: 'patient {mrn, patient, sex, birth_date}; encounters[] {encounter, class, type, status, start, end, length_hours}; records[] {type, count, first, last}; laboratory {count, first, last}; notes on overlaps; time_zone; choices.',
  example: { mrn: 'MRN-0001' },
  async handler(args, ctx) {
    const zone = zoneChoice(args.time_zone);
    const patient = await resolvePatient(ctx.api, args);
    const chart = await loadChart(ctx.api, patient, ctx.cache);
    const encs = chart.of('Encounter').map((e) => encounterRow(e, zone.used)).sort((a, b) => (a.start_ms ?? 0) - (b.start_ms ?? 0));
    const span = (rows) => { let a = Infinity; let b = -Infinity; let undated = 0; for (const r of rows) { const ms = toMs(timeOf(r), zone.used); if (ms == null) { undated += 1; continue; } if (ms < a) a = ms; if (ms > b) b = ms; } return { count: rows.length, first: a === Infinity ? null : fmt(a, zone.used), last: b === -Infinity ? null : fmt(b, zone.used), ...(undated ? { without_a_clinical_date: undated } : {}) }; };
    const records = chart.types.filter((t) => t !== 'Patient').map((t) => ({ type: t, ...span(chart.of(t)) }));
    const overlaps = [];
    for (let i = 0; i < encs.length; i += 1) for (let j = i + 1; j < encs.length; j += 1) { const a = encs[i]; const b = encs[j]; if (a.start_ms != null && b.start_ms != null && b.start_ms <= (a.end_ms ?? a.start_ms) && a.start_ms <= (b.end_ms ?? b.start_ms)) overlaps.push(`${a.encounter} (${a.class}, ${a.start} to ${a.end}) overlaps ${b.encounter} (${b.class}, ${b.start} to ${b.end})`); }
    return {
      patient: identityEcho(patient), time_zone: zone,
      encounters: encs.map(publicEnc),
      encounter_notes: [
        encs.length ? null : 'No Encounter records in this chart.',
        overlaps.length ? `${overlaps.length} pair(s) of encounters overlap in time (for example an emergency visit and the admission that followed). Tools never pick one silently. First: ${overlaps[0]}` : null,
        'class is reported exactly as stored; check length_hours before assuming which record is the inpatient stay.',
      ].filter(Boolean),
      records, laboratory: span(chart.of('Observation').filter(isLab)),
      choices: { patient_match: 'exact identifier match, as in the GUI patient search; no name or fuzzy matching', record_dates: 'first/last use each record\'s clinical time (collection, administration, start), not when it was imported' },
      provenance: { source: chart.source },
    };
  },
};
