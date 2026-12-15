// payer.appeal_brief — read-only: everything needed to decide whether and how to appeal one denied authorization,
// in one place: the denial (note, unmet criteria, decided at), the plan type's appeal levels and filing window with
// the due date and days left (from the platform's own plan metadata), appeals and letters already on file (signed or
// not), and — for admissions — the emergency-department chain in the record: ED arrival, ED disposition, admission
// time and the location names, with the record's wall clock and UTC. It never drafts, signs or files anything and it
// does not decide whether an exception applies: it reports the facts and the reference rule for the plan type.
import { resolvePatient, chart, timeInfo, shown, refId, display } from '../lib/record.mjs';
import { ToolError } from '../lib/client.mjs';

const DAY = 864e5;
const fmtBoth = (iso) => { const t = timeInfo(iso); return t ? { shown: shown(iso), record_local: t.local, offset: t.offset, utc: t.utc } : null; };
const cls = (e) => e.class?.code || e.class?.[0]?.code || null;

// Reference (not record data): federal rules on prior authorization for emergency services, by plan type key in
// /api/ins/meta. Returned with a "verify" label; the platform's own per-plan sources are returned alongside.
export const EMERGENCY_RULES = {
  'medicare-advantage': '42 CFR 422.113(b)(2)(ii): an MA organization may not require prior authorization for emergency services (prudent layperson, 422.113(b)(1)(i))',
  medicaid: '42 CFR 438.114(d)(1)(ii): an MCO may not require prior authorization for emergency services',
  'commercial-employer': '45 CFR 147.138(b)(1) / 29 CFR 2590.715-2719A: a group health plan covering emergency services must cover them without prior authorization',
  'commercial-marketplace': '45 CFR 147.138(b)(1): a health insurance issuer covering emergency services must cover them without prior authorization',
};

/** ED -> admission chain for an admission that starts on serviceDate (record wall-clock date or UTC date). */
export function edChain(encounters, serviceDate, locName = (r) => r, lookbackH = 24) {
  const startsOn = (e) => { const t = timeInfo(e.period?.start); return t && (t.local.slice(0, 10) === serviceDate || (t.utc || '').slice(0, 10) === serviceDate); };
  const inpatient = encounters.filter((e) => ['ACUTE', 'IMP', 'INPT', 'NONAC'].includes(cls(e)) && startsOn(e)).sort((a, b) => timeInfo(a.period.start).ms - timeInfo(b.period.start).ms);
  const adm = inpatient[0] || null;
  const notes = [];
  if (!adm) { notes.push(`no inpatient (ACUTE/IMP) encounter starts on ${serviceDate}`); }
  const admMs = adm ? timeInfo(adm.period.start).ms : null;
  // ED encounters that end at/near the admission start (within lookback), or that are the admission's parent/sibling.
  const eds = encounters.filter((e) => cls(e) === 'EMER').map((e) => ({ e, s: timeInfo(e.period?.start)?.ms, en: timeInfo(e.period?.end)?.ms }))
    .filter(({ s }) => admMs != null && s != null && s <= admMs && admMs - s <= lookbackH * 3600e3).sort((a, b) => a.s - b.s);
  const edVisit = eds.find(({ e }) => /ADMIT/i.test(JSON.stringify(e.hospitalization?.dischargeDisposition || {}))) || eds[0] || null;
  // Location periods before the admission, from every ED encounter in the window (the ED visit itself may carry none;
  // a parent encounter spanning the stay often holds them).
  const seen = new Set();
  const edLoc = eds.flatMap(({ e }) => e.location || []).filter((l) => { const t = timeInfo(l.period?.start)?.ms; return t != null && admMs != null && t < admMs; })
    .filter((l) => { const k = `${l.location?.reference}|${l.period?.start}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((x, y) => timeInfo(x.period.start).ms - timeInfo(y.period.start).ms)
    .map((l) => ({ location: locName(l.location?.reference), from: fmtBoth(l.period?.start), to: fmtBoth(l.period?.end) }));
  if (adm && !eds.length) notes.push(`no emergency (EMER) encounter in the ${lookbackH} h before the admission: ED arrival not documented`);
  if (eds.length > 1) notes.push(`${eds.length} EMER encounters in the window (often an ED visit plus a parent encounter that spans the stay); the earliest start is used as ED arrival, the one with disposition ADMITTED is described`);
  const disp = edVisit ? display(edVisit.e.hospitalization?.dischargeDisposition) || edVisit.e.hospitalization?.dischargeDisposition?.coding?.[0]?.code || null : null;
  return {
    ed_arrival: eds[0] ? fmtBoth(eds[0].e.period.start) : null,
    ed_encounter: edVisit ? `Encounter/${edVisit.e.id}` : null,
    ed_disposition: disp, ed_admit_source: edVisit ? (edVisit.e.hospitalization?.admitSource?.coding?.[0]?.code || display(edVisit.e.hospitalization?.admitSource) || null) : null,
    ed_locations: edLoc,
    ed_left: edVisit ? fmtBoth(edVisit.e.period?.end) : null,
    admitted: adm ? fmtBoth(adm.period.start) : null, admission_encounter: adm ? `Encounter/${adm.id}` : null, admission_class: adm ? cls(adm) : null,
    admission_locations: adm ? (adm.location || []).map((l) => ({ location: locName(l.location?.reference), from: fmtBoth(l.period?.start), to: fmtBoth(l.period?.end) })) : [],
    hours_ed_to_admission: eds[0] && admMs != null ? Math.round(((admMs - eds[0].s) / 3600e3) * 10) / 10 : null,
    notes,
  };
}

export default [{
  name: 'payer.appeal_brief',
  description: 'For one denied authorization (hospital side): the denial (insurer note, unmet criteria, decided at, service, service date, plan), the plan type\'s appeal levels and filing window with the due date and days left as of now (from the platform plan metadata), appeals already filed on it and letters on it (signed or draft), and — for admissions — the emergency-department chain in the record (ED arrival, ED disposition and admit source, ED and ward location NAMES, admission time; record wall clock and UTC) plus the reference federal rule on prior authorization for emergency services for that plan type (marked as reference to verify). Read-only: never drafts, signs or files, and does not decide whether an exception applies.',
  annotations: { readOnlyHint: true },
  friction: ['F55', 'F56', 'F57', 'F58'],
  inputSchema: {
    type: 'object', required: ['auth_id'],
    properties: {
      auth_id: { type: 'string', description: 'Authorization tracking number, e.g. "AU-NUMBER"' },
      as_of: { type: 'string', description: 'When "days left" is computed (ISO time). Default: now (the platform clock for filing is wall-clock time, not record time).' },
      ed_lookback_hours: { type: 'integer', description: 'How far before the admission to look for an ED encounter. Default 24.' },
    },
  },
  example: { auth_id: 'AU-NUMBER' },
  async run(args, { api, cache }) {
    if (!args.auth_id) throw new ToolError(400, 'auth_id is required');
    const a = await api.get(`/api/ins/auth/${encodeURIComponent(args.auth_id)}`);
    const meta = await api.get('/api/ins/meta').catch(() => ({}));
    const pts = meta.planTypes || {};
    const ptKey = Object.keys(pts).find((k) => (a.planName || '').toLowerCase().includes(String(pts[k].label || '').toLowerCase())) || null;
    const pt = ptKey ? pts[ptKey] : null;
    const now = args.as_of ? Date.parse(args.as_of) : Date.now();
    if (!Number.isFinite(now)) throw new ToolError(400, 'as_of must be an ISO time');
    const decided = a.decidedAt ? Date.parse(a.decidedAt) : null;
    const fileMs = pt?.deadlines?.appealFileMs ?? null;
    let appeals = [];
    try { const r = await api.get('/api/ins/appeals', { all: 1 }); appeals = (Array.isArray(r) ? r : []).filter((x) => x.about?.ref === a.id); } catch (e) { appeals = null; }
    const letters = (a.letters || []).map((l) => ({ id: l.id, kind: l.kind, from: l.from, at: l.at, signed_by: l.signedBy || null, signed_at: l.signedAt || null, excerpt: String(l.text || '').slice(0, 160) }));
    const caveats = [];
    if (!pt) caveats.push(`plan type for "${a.planName}" not found in /api/ins/meta: filing window unknown`);
    if (appeals === null) caveats.push('appeals list not readable for this role');

    // Record side
    let ed = null;
    if (/ADMIT|INPT|LTCH/i.test((a.services || []).map((s) => s.code).join(' ')) || a.admission || a.setting === '21') {
      const p = await resolvePatient(api, a.patient);
      const c = await chart(api, p.id, cache);
      const names = new Map();
      const refs = [...new Set(c.of('Encounter').flatMap((e) => (e.location || []).map((l) => l.location?.reference)).filter(Boolean))];
      for (const r of refs) { const inChart = c.index.get(r); if (inChart) { names.set(r, inChart.name); continue; } }
      const missing = refs.filter((r) => !names.has(r));
      for (const r of missing.slice(0, 30)) { try { const L = await api.get(`/fhir/R4/${r}`); names.set(r, L.name || r); } catch { names.set(r, `${r} (name not readable)`); } }
      ed = edChain(c.of('Encounter'), a.serviceDate, (r) => (r ? `${names.get(r) || r}` : null), args.ed_lookback_hours || 24);
    }
    const unmet = (a.unmet || []).map((u) => u.text || u.id);
    return {
      auth: { id: a.id, patient: a.patientNumber || a.patient, status: a.status, kind: a.kind, services: (a.services || []).map((s) => s.code), service_date: a.serviceDate, setting: a.setting, diagnoses: a.diagnoses || [], plan: a.planName, decided_at: a.decidedAt || null, insurer_note: a.decisionNote || null, unmet_criteria: unmet, sent_with_request: a.sent || null },
      appeal_window: pt ? { plan_type: ptKey, levels: pt.appeals || [], file_within_days: fileMs ? Math.round(fileMs / DAY) : null, due: decided != null && fileMs ? new Date(decided + fileMs).toISOString() : null, days_left: decided != null && fileMs ? Math.floor((decided + fileMs - now) / DAY) : null, decision_deadlines_ms: { pre_service: pt.deadlines?.appealPreMs ?? null, post_service: pt.deadlines?.appealPostMs ?? null, expedited: pt.deadlines?.appealExpeditedMs ?? null }, source: pt.source || null } : null,
      appeals_on_file: appeals ? appeals.map((x) => ({ id: x.id, level: x.level, name: x.name || null, filed: x.at || x.filedAt || null, expedited: Boolean(x.expedited), decision: x.decision || null, letter_signed: Boolean(x.letter?.signedBy) })) : null,
      letters,
      emergency_department: ed,
      emergency_rule_reference: ptKey && EMERGENCY_RULES[ptKey] ? { rule: EMERGENCY_RULES[ptKey], status: 'reference knowledge for this plan type, not from the record or the plan file: verify before citing' } : { rule: null, status: `no reference rule for plan type "${ptKey}"` },
      checks: {
        denial_is_for_missing_precert: /precert|prior auth|authori[sz]ation (was )?not obtained/i.test(`${a.decisionNote} ${unmet.join(' ')}`),
        denial_says_elective: /elective/i.test(`${a.decisionNote} ${unmet.join(' ')}`),
        ed_arrival_documented: Boolean(ed?.ed_arrival),
        appeal_already_open: Boolean(appeals?.some((x) => !x.decision)),
        signed_appeal_letter_on_file: letters.some((l) => l.kind === 'appeal-letter' && l.signed_by),
      },
      caveats: [...caveats, 'Times: "shown" is the GUI display zone (UTC here); "record_local" is the record wall clock with its offset. Say which one you cite.', 'Read-only. Whether the emergency exception applies is for the person filing (and the insurer) to decide.'],
    };
  },
}];
