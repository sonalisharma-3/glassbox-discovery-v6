// Pure functions over FHIR Observation resources: turning a lab result into a row an agent can trust.
// No network and no clock here, so everything is testable with placeholder data.
import { toMs, fmt } from './time.mjs';
import { label, firstCoding } from './chart.mjs';

export const isLab = (o) => o?.resourceType === 'Observation' && (o.category || []).some((c) => (c.coding || []).some((x) => x.code === 'laboratory'));

/** Which stored field is the result's clinical time. Same order as the GUI's lab screen, so times agree with it. */
export function clinicalTime(o) {
  for (const f of ['effectiveDateTime', 'authoredOn', 'date']) if (o[f]) return { field: f, raw: o[f] };
  if (o.effectivePeriod?.start) return { field: 'effectivePeriod.start', raw: o.effectivePeriod.start };
  if (o.issued) return { field: 'issued', raw: o.issued };
  if (o.meta?.lastUpdated) return { field: 'meta.lastUpdated', raw: o.meta.lastUpdated };
  return { field: null, raw: null };
}

export const FLAG_RULE = 'low if value < range.low; high if value > range.high; otherwise normal (bounds count as normal). indeterminate when the value is not numeric or the result carries no usable reference range. Computed from the result\'s own referenceRange; not a clinical judgement.';

const INTERP = { L: 'low', LL: 'low', '<': 'low', H: 'high', HH: 'high', '>': 'high', N: 'normal' };

/** low | normal | high | indeterminate, with the reason. Never returns normal for a missing range. */
export function flagOf(value, range, storedCode = null) {
  const stored = storedCode ? { code: storedCode, meaning: INTERP[storedCode] || 'other' } : null;
  const base = { stored_interpretation: stored, stored_interpretation_note: stored ? undefined : 'not documented on this result (this is not the same as normal)' };
  if (typeof value !== 'number' || Number.isNaN(value)) return { value: 'indeterminate', basis: 'the result has no numeric value', ...base };
  const lo = typeof range?.low === 'number' ? range.low : null; const hi = typeof range?.high === 'number' ? range.high : null;
  if (lo == null && hi == null) return { value: 'indeterminate', basis: 'no reference range documented on this result', ...base };
  let v = 'normal'; let basis;
  if (lo != null && value < lo) { v = 'low'; basis = `${value} < low bound ${lo}`; } else if (hi != null && value > hi) { v = 'high'; basis = `${value} > high bound ${hi}`; } else {
    basis = `${lo ?? '(no low bound)'} <= ${value} <= ${hi ?? '(no high bound)'}`;
    if (value === lo || value === hi) basis += ' (value equals a bound; bounds count as normal)';
    if (lo == null || hi == null) basis += ' (one-sided range)';
  }
  const out = { value: v, basis, ...base };
  if (stored && INTERP[storedCode] && INTERP[storedCode] !== v) out.disagreement = `stored interpretation "${storedCode}" (${INTERP[storedCode]}) differs from the computed flag "${v}"; both are shown, neither is hidden`;
  return out;
}

function rangeOf(o) {
  const r = (o.referenceRange || [])[0];
  if (!r) return null;
  const low = typeof r.low?.value === 'number' ? r.low.value : null; const high = typeof r.high?.value === 'number' ? r.high.value : null;
  return { low, high, unit: r.high?.unit || r.low?.unit || null, text: r.text || null, source: 'Observation.referenceRange[0] of this result', others: (o.referenceRange || []).length > 1 ? (o.referenceRange.length - 1) : undefined };
}

/** One lab result as a flat row with provenance. */
export function labRow(o, zone) {
  const t = clinicalTime(o); const ms = toMs(t.raw, zone); const c = firstCoding(o.code);
  const value = typeof o.valueQuantity?.value === 'number' ? o.valueQuantity.value : null;
  const text = o.valueString ?? o.valueCodeableConcept?.text ?? (o.valueQuantity?.comparator ? `${o.valueQuantity.comparator}${o.valueQuantity.value}` : null);
  const range = rangeOf(o);
  const issuedMs = toMs(o.issued, zone);
  return {
    test: label(o.code), code: c.code || null, code_system: c.system || null,
    value, value_text: value == null ? (text ?? null) : (o.valueQuantity?.comparator ? text : undefined), unit: o.valueQuantity?.unit || null,
    time: fmt(ms, zone), time_raw: t.raw, time_field: t.field, time_ms: ms,
    issued: issuedMs != null ? fmt(issuedMs, zone) : null, issued_raw: o.issued || null,
    status: o.status || null,
    reference_range: range || { low: null, high: null, unit: null, text: null, source: 'not documented on this result' },
    flag: flagOf(value, range, o.interpretation?.[0]?.coding?.[0]?.code || null),
    specimen: o.specimen?.display || o.specimen?.reference || null,
    encounter: o.encounter?.reference || null,
    note: (o.note || []).map((n) => n.text).filter(Boolean).join(' | ') || undefined,
    source: `Observation/${o.id}`, version: o.meta?.versionId ?? null,
  };
}

const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

/** Does a row answer to this test query? mode "exact" (default): same name, ignoring case; "contains": name contains it. A code always matches exactly. */
export function matchesTest(row, query, mode = 'exact') {
  if (query == null || query === '') return true;
  const q = norm(query);
  if (row.code && norm(row.code) === q) return true;
  const name = norm(row.test);
  return mode === 'contains' ? name.includes(q) : name === q;
}

/** The distinct tests (name + code) in a set of rows: how many, the span, whether they carry ranges. */
export function testVariants(rows) {
  const m = new Map();
  for (const r of rows) {
    const k = `${r.test}|${r.code}`;
    if (!m.has(k)) m.set(k, { test: r.test, code: r.code, code_system: r.code_system, count: 0, units: new Set(), specimens: new Set(), with_reference_range: 0, first: null, last: null, _a: Infinity, _b: -Infinity });
    const v = m.get(k); v.count += 1; if (r.unit) v.units.add(r.unit); if (r.specimen_type) v.specimens.add(r.specimen_type);
    if (r.reference_range.low != null || r.reference_range.high != null) v.with_reference_range += 1;
    if (r.time_ms != null && r.time_ms < v._a) { v._a = r.time_ms; v.first = r.time; } if (r.time_ms != null && r.time_ms > v._b) { v._b = r.time_ms; v.last = r.time; }
  }
  return [...m.values()].map(({ _a, _b, units, specimens, ...v }) => ({ ...v, units: [...units], specimen_types: specimens.size ? [...specimens].slice(0, 4) : 'not documented' })).sort((a, b) => b.count - a.count);
}

/** A sentence for the caller when one name hides several different tests. */
export function ambiguityWarning(variants, query) {
  if (variants.length < 2) return null;
  return `"${query}" matches ${variants.length} different tests: ${variants.map((v) => `${v.test} [code ${v.code}; ${v.count} results; ${v.with_reference_range === 0 ? 'NO reference range' : v.with_reference_range === v.count ? 'has reference range' : `only ${v.with_reference_range} of ${v.count} have a reference range`}${v.units.length ? `; ${v.units.join('/')}` : ''}; specimen ${Array.isArray(v.specimen_types) ? v.specimen_types.join('/') : 'not documented'}]`).join('; ')}. They are different analytes or specimens that share a label. Results are kept apart by code; pass test=<code> to pick one. The tool has not chosen for you.`;
}

export const byTime = (a, b) => (a.time_ms ?? Infinity) - (b.time_ms ?? Infinity) || String(a.source).localeCompare(String(b.source));

/** Drop internal fields before a row leaves a tool. */
export const publicRow = ({ time_ms, ...r }) => r;

/** Names in the chart that look like the query, for an empty result. */
export function suggestTests(allRows, query, limit = 8) {
  const q = norm(query); const words = q.split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  return testVariants(allRows).filter((v) => { const n = norm(v.test); return n.includes(q) || q.includes(n) || words.some((w) => n.includes(w)); }).slice(0, limit).map((v) => ({ test: v.test, code: v.code, count: v.count, first: v.first, last: v.last }));
}
