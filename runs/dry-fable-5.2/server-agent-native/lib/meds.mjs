// Pure functions over FHIR MedicationAdministration resources.
import { toMs, fmt } from './time.mjs';
import { label, firstCoding } from './chart.mjs';

export function adminTime(a) {
  if (a.effectiveDateTime) return { field: 'effectiveDateTime', raw: a.effectiveDateTime, end: null };
  if (a.effectivePeriod?.start) return { field: 'effectivePeriod.start', raw: a.effectivePeriod.start, end: a.effectivePeriod.end || null };
  if (a.meta?.lastUpdated) return { field: 'meta.lastUpdated', raw: a.meta.lastUpdated, end: null };
  return { field: null, raw: null, end: null };
}

export function adminRow(a, zone) {
  const t = adminTime(a); const ms = toMs(t.raw, zone); const endMs = toMs(t.end, zone);
  const drug = label(a.medicationCodeableConcept) || a.medicationReference?.display || a.medicationReference?.reference || '';
  const c = firstCoding(a.medicationCodeableConcept);
  const d = a.dosage || {};
  return {
    drug, drug_code: c.code || null, drug_code_system: c.system || null,
    time: fmt(ms, zone), time_raw: t.raw, time_field: t.field, time_ms: ms,
    end_time: endMs != null ? fmt(endMs, zone) : null,
    dose: typeof d.dose?.value === 'number' ? d.dose.value : null, dose_unit: d.dose?.unit || null,
    // Stored doses can carry single-precision noise (for example 10.000000298); dose is as stored, dose_rounded is to 3 decimals.
    dose_rounded: typeof d.dose?.value === 'number' ? Math.round(d.dose.value * 1000) / 1000 : null,
    rate: typeof d.rateQuantity?.value === 'number' ? `${d.rateQuantity.value} ${d.rateQuantity.unit || ''}`.trim() : null,
    route: label(d.route) || null, method: label(d.method) || null, dosage_text: d.text || null,
    status: a.status || null,
    status_note: a.status && a.status !== 'completed' ? `status is "${a.status}": this may not be a dose that was given` : undefined,
    request: a.request?.reference || null, encounter: a.context?.reference || null,
    performer: a.performer?.[0]?.actor?.display || null,
    source: `MedicationAdministration/${a.id}`, version: a.meta?.versionId ?? null,
  };
}

const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

/** Text match on the drug label, its code or the free-text dosage line. No synonym or brand/generic guessing. */
export function matchesDrug(row, query, mode = 'contains') {
  if (query == null || query === '') return true;
  const q = norm(query);
  const fields = [row.drug, row.drug_code, row.dosage_text, row.ordered_as].map(norm).filter(Boolean);
  return mode === 'exact' ? fields.some((f) => f === q) : fields.some((f) => f.includes(q));
}

export function drugLabels(rows, limit = 40) {
  const m = new Map();
  const ordered = new Map();
  for (const r of rows) { m.set(r.drug, (m.get(r.drug) || 0) + 1); if (r.ordered_as) ordered.set(r.drug, r.ordered_as); }
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([drug, count]) => ({ drug, count, ...(ordered.has(drug) ? { ordered_as: ordered.get(drug) } : {}) }));
}

export const publicAdmin = ({ time_ms, ...r }) => r;
