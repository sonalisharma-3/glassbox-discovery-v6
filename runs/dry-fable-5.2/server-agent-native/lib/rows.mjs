// Chart rows for one patient, built once per tool call and shared by the lab, medication and timeline tools.
import { loadChart, label } from './chart.mjs';
import { isLab, labRow, byTime } from './labs.mjs';
import { adminRow } from './meds.mjs';
import { encounterRow } from './common.mjs';

export async function patientRows(ctx, patient, zone) {
  const key = `rows:${patient.id}:${zone}`;
  if (ctx.cache.has(key)) return ctx.cache.get(key);
  const chart = await loadChart(ctx.api, patient, ctx.cache);
  const labsAll = chart.of('Observation').filter(isLab);
  const cancelled = labsAll.filter((o) => ['cancelled', 'entered-in-error'].includes(o.status)).length;
  const specimens = new Map(chart.of('Specimen').map((sp) => [`Specimen/${sp.id}`, sp]));
  const labs = labsAll.filter((o) => !['cancelled', 'entered-in-error'].includes(o.status)).map((o) => {
    const row = labRow(o, zone); const sp = specimens.get(o.specimen?.reference);
    // Specimen type as recorded on the linked Specimen record; "not documented" stays null rather than being guessed from the test name.
    row.specimen_type = sp ? (label(sp.type) || null) : null;
    return row;
  }).sort(byTime);
  const requests = new Map(chart.of('MedicationRequest').map((r) => [`MedicationRequest/${r.id}`, r]));
  const medications = new Map(chart.of('Medication').map((m) => [`Medication/${m.id}`, m]));
  const admins = chart.of('MedicationAdministration').map((a) => {
    const row = adminRow(a, zone); const rq = requests.get(a.request?.reference);
    // The order this dose was charted against, when the record links one: its label is often the readable name behind a coded bedside label.
    const med = rq ? (label(rq.medicationCodeableConcept) || rq.medicationReference?.display || label(medications.get(rq.medicationReference?.reference)?.code) || null) : null;
    row.ordered_as = med && med !== row.drug ? med : null;
    row.ordered_as_source = row.ordered_as ? a.request.reference : null;
    return row;
  }).sort(byTime);
  const encounters = chart.of('Encounter').map((e) => encounterRow(e, zone)).sort((a, b) => (a.start_ms ?? 0) - (b.start_ms ?? 0));
  const out = { chart, labs, admins, encounters, labs_excluded: cancelled, source: chart.source };
  ctx.cache.set(key, out);
  return out;
}

export const spanOf = (rows) => (rows.length ? { count: rows.length, first: rows.find((r) => r.time)?.time || null, last: [...rows].reverse().find((r) => r.time)?.time || null } : { count: 0, first: null, last: null });
