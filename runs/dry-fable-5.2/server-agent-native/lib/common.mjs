// Input pieces and small helpers shared by several tools.
import { zoneChoice, parseInputTime, isDateOnly, toMs, fmt } from './time.mjs';

export const PATIENT_INPUTS = {
  mrn: { type: 'string', description: 'Medical record number exactly as the GUI shows it, for example "MRN-0001". Give this or patient_id.' },
  patient_id: { type: 'string', description: 'FHIR Patient id (alternative to mrn).' },
};
export const COMMON_INPUTS = {
  time_zone: { type: 'string', description: 'IANA zone used to read your input times and to print result times. Default UTC. The GUI prints times in its browser\'s zone, so pass that zone if your times come from a GUI that is not in UTC. The zone used is always echoed.' },
  branch: { type: 'string', description: 'Record branch. Usually given once in the query string (?branch=) instead.' },
};

/** from/to window in ms. A date-only "to" covers that whole day. */
export function windowOf(args, zone) {
  const from = parseInputTime(args.from, zone, 'from');
  let to = parseInputTime(args.to, zone, 'to');
  if (to != null && isDateOnly(args.to)) to += 24 * 3600 * 1000 - 1;
  if (from != null && to != null && to < from) throw Object.assign(new Error(`"to" (${args.to}) is before "from" (${args.from})`), { status: 400 });
  return { from, to, text: from == null && to == null ? 'whole record' : `${from != null ? fmt(from, zone) : 'start of record'} to ${to != null ? fmt(to, zone) : 'end of record'} (inclusive)` };
}
export const inWindow = (ms, w) => ms != null && (w.from == null || ms >= w.from) && (w.to == null || ms <= w.to);

export function limitOf(args, def = 50, max = 2000) {
  const n = args.limit == null ? def : Number(args.limit);
  if (!Number.isFinite(n) || n < 1) throw Object.assign(new Error('limit must be a positive number'), { status: 400 });
  return Math.min(Math.floor(n), max);
}

export function oneOf(value, allowed, name, def) {
  if (value == null || value === '') return def;
  if (!allowed.includes(value)) throw Object.assign(new Error(`${name} must be one of: ${allowed.join(', ')}`), { status: 400 });
  return value;
}

/** Encounters as stored: class and dates are reported, never reinterpreted. */
export function encounterRow(e, zone) {
  const a = toMs(e.period?.start, zone); const b = toMs(e.period?.end, zone);
  return {
    encounter: `Encounter/${e.id}`, class: e.class?.code || e.class?.display || null, class_display: e.class?.display || null,
    type: (e.type || []).map((t) => t.text || t.coding?.[0]?.display || t.coding?.[0]?.code).filter(Boolean).join('; ') || null,
    status: e.status || null, start: fmt(a, zone), end: b != null ? fmt(b, zone) : null, start_raw: e.period?.start || null, end_raw: e.period?.end || null,
    length_hours: a != null && b != null ? Math.round((b - a) / 360000) / 10 : null,
    service: e.serviceType?.text || e.serviceType?.coding?.[0]?.display || null,
    start_ms: a, end_ms: b,
  };
}
/** Which encounters contain an instant. Overlapping stays are all returned; none is chosen silently. */
export function encountersAt(encRows, ms) {
  return encRows.filter((e) => e.start_ms != null && ms >= e.start_ms && (e.end_ms == null || ms <= e.end_ms)).map((e) => ({ encounter: e.encounter, class: e.class, start: e.start, end: e.end }));
}
export const publicEnc = ({ start_ms, end_ms, ...e }) => e;
export { zoneChoice };
