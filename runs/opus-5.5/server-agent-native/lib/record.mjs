// Shared, pure helpers over FHIR resources returned by the platform API.
import { ToolError } from './client.mjs';

// ---------- time ----------
// The record stores ISO strings with an offset (e.g. 2150-01-01T08:12:00-05:00). The GUI renders them in
// the BROWSER's time zone. Tools report the record's own wall clock ("local", as written in the record),
// the offset, and UTC, and compare times on the UTC instant.
export function timeInfo(iso) {
  if (!iso) return null;
  const s = String(iso);
  const m = s.match(/^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2})(?::(\d{2}))?)?(.*)$/);
  const ms = Date.parse(s.length === 10 ? `${s}T00:00:00Z` : s);
  return {
    local: m ? `${m[1]}${m[2] ? ` ${m[2]}` : ''}` : s,
    offset: m && m[4] ? (m[4] === 'Z' ? '+00:00' : m[4].replace(/^\.\d+/, '') || null) : null,
    utc: Number.isNaN(ms) ? null : new Date(ms).toISOString().replace('.000Z', 'Z'),
    ms: Number.isNaN(ms) ? null : ms,
  };
}
export const localOf = (iso) => timeInfo(iso)?.local ?? null;

// Display zone. Default 'UTC' = what the GUI shows in this deployment (the browser renders times in its own zone, UTC here).
// 'record' = the wall clock written in the record (its own -04:00/-05:00 offsets). Or a fixed offset '+HH:MM'.
let ZONE = 'UTC';
export function setZone(z) { ZONE = !z ? 'UTC' : String(z); }
export const zoneNote = () => `Times shown in zone "${ZONE}" (default UTC = the times the GUI displays here; pass tz:"record" for the record's own wall clock with its -04/-05:00 offsets, or tz:"+HH:MM"). Inputs like "YYYY-MM-DD HH:MM" are read in the same zone.`;
const pad = (n) => String(n).padStart(2, '0');
function offMinutes(z) { const m = String(z).match(/^([+-])(\d{2}):(\d{2})$/); return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0; }
export function shown(iso) {
  const t = timeInfo(iso); if (!t || t.ms === null) return t?.local ?? null;
  if (ZONE === 'record') return t.local;
  const d = new Date(t.ms + offMinutes(ZONE === 'UTC' ? '+00:00' : ZONE) * 60000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}
export const inputOffset = (recordOffset) => (ZONE === 'record' ? recordOffset : ZONE === 'UTC' ? '+00:00' : ZONE);

/**
 * Parse a caller time. Accepts full ISO with offset, or "YYYY-MM-DD HH:MM" / "YYYY-MM-DD" which is read as the
 * record's wall clock using `defaultOffset` (the offset most of this patient's records carry).
 */
export function parseTime(input, defaultOffset = '+00:00') {
  if (input === undefined || input === null || input === '') return null;
  const s = String(input).trim();
  if (/[zZ]$|[+-]\d{2}:\d{2}$/.test(s)) { const ms = Date.parse(s.replace(' ', 'T')); if (Number.isNaN(ms)) throw new ToolError(400, `Cannot read time "${s}"`); return ms; }
  const m = s.match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!m) throw new ToolError(400, `Cannot read time "${s}". Use "YYYY-MM-DD HH:MM" (record wall clock) or ISO with offset.`);
  const iso = `${m[1]}T${m[2] || '00'}:${m[3] || '00'}:${m[4] || '00'}${defaultOffset || '+00:00'}`;
  return Date.parse(iso);
}

export function dominantOffset(resources) {
  const counts = new Map();
  for (const r of resources.slice(0, 400)) {
    const t = r.effectiveDateTime || r.issued || r.period?.start || r.authoredOn;
    const off = timeInfo(t)?.offset; if (off) counts.set(off, (counts.get(off) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '+00:00';
}

// ---------- codeable concepts ----------
export const display = (cc) => { const c = Array.isArray(cc) ? cc[0] : cc; return c?.text || c?.coding?.find((x) => x.display)?.display || c?.coding?.[0]?.code || ''; };
export const codes = (cc) => (Array.isArray(cc) ? cc : [cc]).flatMap((c) => (c?.coding || []).map((x) => ({ system: x.system, code: x.code, display: x.display })));
export const hasCategory = (r, code) => (r.category ? (Array.isArray(r.category) ? r.category : [r.category]) : []).some((c) => (c.coding || []).some((x) => x.code === code) || c.text === code);
export const refId = (ref) => (ref?.reference || '').split('/').pop() || null;

// ---------- patient ----------
export const mrnOf = (p) => p?.identifier?.find((i) => i.type?.coding?.some((c) => c.code === 'MR'))?.value ?? p?.identifier?.find((i) => /mrn/i.test(i.system || ''))?.value ?? null;

const UUIDISH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Resolve an MRN or Patient id to the Patient resource on the caller's branch. */
export async function resolvePatient(api, patient) {
  if (!patient) throw new ToolError(400, 'patient is required (MRN such as "MRN-0001" or a Patient id)');
  const s = String(patient).replace(/^Patient\//, '').trim();
  if (UUIDISH.test(s)) {
    try { return await api.get(`/fhir/R4/Patient/${s}`); } catch (e) { if (e.status !== 404) throw e; }
  }
  const b = await api.get('/fhir/R4/Patient', { identifier: s });
  const hits = (b.entry || []).map((e) => e.resource);
  if (!hits.length) throw new ToolError(404, `No patient with MRN or id "${s}" on branch ${api.branch}`);
  if (hits.length > 1) throw new ToolError(409, `MRN "${s}" matches ${hits.length} patients: ${hits.map((h) => h.id).join(', ')}`);
  return hits[0];
}

/** Whole chart ($everything), cached per call context. */
export async function chart(api, patientId, cache) {
  const key = `${api.branch}|${patientId}`;
  if (cache?.has(key)) return cache.get(key);
  const p = (async () => {
    const b = await api.get(`/fhir/R4/Patient/${patientId}/$everything`);
    const all = (b.entry || []).map((e) => e.resource);
    const by = new Map();
    for (const r of all) { if (!by.has(r.resourceType)) by.set(r.resourceType, []); by.get(r.resourceType).push(r); }
    const of = (t) => by.get(t) || [];
    const index = new Map(all.map((r) => [`${r.resourceType}/${r.id}`, r]));
    return { all, of, index, offset: dominantOffset([...of('Observation'), ...of('MedicationAdministration'), ...of('Encounter')]) };
  })();
  cache?.set(key, p);
  return p;
}

// ---------- labs ----------
export function labRow(o, c) {
  const spec = c.index.get(`Specimen/${refId(o.specimen)}`);
  const specimen = spec ? display(spec.type) : null;
  const t = timeInfo(o.effectiveDateTime || o.effectivePeriod?.start || o.issued);
  const rr = o.referenceRange?.[0];
  const v = o.valueQuantity?.value;
  const low = rr?.low?.value ?? null; const high = rr?.high?.value ?? null;
  let flag = null; let flagBasis = null;
  if (typeof v === 'number' && (low !== null || high !== null)) {
    flag = low !== null && v < low ? 'low' : high !== null && v > high ? 'high' : 'normal';
    flagBasis = `value ${v} vs reference range ${low ?? '-inf'}-${high ?? '+inf'} (inclusive bounds count as normal)`;
  } else if (typeof v === 'number') flagBasis = 'no reference range on this result: flag not determined';
  const interp = display(o.interpretation);
  return {
    id: `Observation/${o.id}`,
    name: display(o.code),
    code: o.code?.coding?.[0]?.code ?? null,
    code_system: o.code?.coding?.[0]?.system ?? null,
    specimen: specimen || 'not recorded',
    value: v ?? o.valueString ?? display(o.valueCodeableConcept) ?? null,
    unit: o.valueQuantity?.unit ?? null,
    reference_low: low, reference_high: high,
    flag, flag_basis: flagBasis,
    record_interpretation: interp || null,
    time: shown(o.effectiveDateTime || o.effectivePeriod?.start || o.issued), time_record_local: t?.local ?? null, time_offset: t?.offset ?? null, _ms: t?.ms ?? null,
    issued: shown(o.issued),
    status: o.status,
    encounter: o.encounter?.reference ?? null,
    specimen_ref: o.specimen?.reference ?? null,
  };
}

export const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9%]+/g, ' ').trim();

/** Match an analyte query against a lab row: exact name, code, or all query words present. */
export function analyteMatch(row, q) {
  const nq = norm(q); if (!nq) return 0;
  const nn = norm(row.name);
  if (row.code && String(row.code) === String(q).trim()) return 3;
  if (nn === nq) return 3;
  const words = nq.split(' ');
  if (words.every((w) => nn.split(' ').includes(w))) return 2;
  if (nn.includes(nq)) return 1;
  return 0;
}

// ---------- medications ----------
export function adminRow(a, c) {
  const req = c.index.get(`MedicationRequest/${refId(a.request)}`);
  const own = display(a.medicationCodeableConcept) || a.medicationReference?.display || '';
  const reqName = req ? display(req.medicationCodeableConcept) || req.medicationReference?.display || '' : '';
  const t = timeInfo(a.effectiveDateTime || a.effectivePeriod?.start);
  const route = display(a.dosage?.route) || (req ? display(req.dosageInstruction?.[0]?.route) : '') || null;
  return {
    id: `MedicationAdministration/${a.id}`,
    name: reqName || own || 'unnamed medication',
    name_in_record: own || null,
    name_from_order: reqName || null,
    dose: a.dosage?.dose?.value ?? null, dose_unit: a.dosage?.dose?.unit ?? null,
    route, method: display(a.dosage?.method) || null,
    status: a.status || null,
    source: /icu/i.test(a.meta?.profile?.[0] || '') ? 'ICU input record' : 'medication administration record (MAR)',
    time: shown(a.effectiveDateTime || a.effectivePeriod?.start), time_record_local: t?.local ?? null, time_offset: t?.offset ?? null, _ms: t?.ms ?? null,
    end: shown(a.effectivePeriod?.end),
    order: a.request?.reference ?? null,
    encounter: a.context?.reference ?? null,
  };
}

export const strip = (rows) => rows.map(({ _ms, ...r }) => r);

/** Parse a possibly censored lab value: 3.2, "LESS THAN 1.0", "<1.0", ">500", "GREATER THAN 9". */
export function numericValue(v) {
  if (typeof v === 'number') return { value: v, qualifier: '=', text: String(v) };
  const s = String(v ?? '').trim();
  const m = s.match(/^(less than|greater than|<=|>=|<|>)?\s*(-?\d+(?:\.\d+)?)\s*\.?$/i);
  if (!m) return { value: null, qualifier: null, text: s || null };
  const q = (m[1] || '=').toLowerCase();
  const qualifier = q === 'less than' ? '<' : q === 'greater than' ? '>' : q;
  return { value: Number(m[2]), qualifier, text: s };
}
