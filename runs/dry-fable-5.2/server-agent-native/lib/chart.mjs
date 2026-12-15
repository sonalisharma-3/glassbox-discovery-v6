// Patient resolution and chart loading, shared by the tools. One chart read per patient per tool call.
import { ApiError } from './client.mjs';

const MRN_SYSTEM_HINT = 'mrn';
export const mrnOf = (p) => (p?.identifier || []).find((i) => String(i.system || '').toLowerCase().includes(MRN_SYSTEM_HINT) || i.type?.coding?.some((c) => c.code === 'MR'))?.value || p?.identifier?.[0]?.value || null;

/** Find one patient by MRN or by id. Never guesses between several matches. */
export async function resolvePatient(api, args) {
  const mrn = args.mrn ? String(args.mrn).trim().toUpperCase() : null;
  const id = args.patient_id ? String(args.patient_id).trim().replace(/^Patient\//, '') : null;
  if (!mrn && !id) throw new ApiError(400, 'Give mrn (for example "MRN-0001") or patient_id.', 'agent-native');
  let patient = null;
  if (id) patient = await api.get(`/fhir/R4/Patient/${encodeURIComponent(id)}`);
  else {
    const rows = await api.resources('/fhir/R4/Patient', { identifier: mrn });
    if (!rows.length) throw new ApiError(404, `No patient with MRN "${mrn}" on branch "${api.branch}". The search is an exact match on the identifier, as in the GUI's patient search.`, 'agent-native');
    if (rows.length > 1) throw new ApiError(409, `MRN "${mrn}" matches ${rows.length} patients (${rows.map((r) => `Patient/${r.id}`).join(', ')}); pass patient_id to choose.`, 'agent-native');
    [patient] = rows;
  }
  return { id: patient.id, ref: `Patient/${patient.id}`, mrn: mrnOf(patient), sex: patient.gender || null, birth_date: patient.birthDate || null, resource: patient };
}

/** The whole chart, the same read the GUI's chart makes ($everything), grouped by resource type. */
export async function loadChart(api, patient, cache) {
  if (cache?.has(patient.id)) return cache.get(patient.id);
  const all = await api.resources(`/fhir/R4/Patient/${encodeURIComponent(patient.id)}/$everything`, {});
  const byType = new Map();
  for (const r of all) { if (!byType.has(r.resourceType)) byType.set(r.resourceType, []); byType.get(r.resourceType).push(r); }
  const chart = { all, of: (type) => byType.get(type) || [], types: [...byType.keys()].sort(), source: `GET /fhir/R4/Patient/${patient.id}/$everything (branch ${api.branch})` };
  cache?.set(patient.id, chart);
  return chart;
}

export const identityEcho = (patient) => ({ mrn: patient.mrn, patient: patient.ref, sex: patient.sex, birth_date: patient.birth_date });

/** First human-readable label of a CodeableConcept, then its code. */
export const label = (cc) => { const c = Array.isArray(cc) ? cc[0] : cc; return c?.text || c?.coding?.find((x) => x.display)?.display || c?.coding?.[0]?.code || ''; };
export const firstCoding = (cc) => (Array.isArray(cc) ? cc[0] : cc)?.coding?.[0] || {};
