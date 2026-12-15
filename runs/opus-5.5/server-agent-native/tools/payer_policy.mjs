// payer.policy_check — read-only: for one patient and one service code, the plan on file, whether the plan needs
// prior authorization, the plan's coverage policy (id, version, source) and, criterion by criterion, the evidence in
// the chart AS OF a reference date: value, unit, date and source Observation id, with stated window rules, later
// results excluded, ratios computed from their parts (shown with the inputs), and missing data reported as missing.
// It never answers the plan's questions, never submits, and never decides coverage: criteria the policy leaves to a
// person ("answer" / judgement) are returned as needs_person with the related evidence found, not as met.
import { resolvePatient, chart, labRow, hasCategory, display, codes, norm, shown, timeInfo, mrnOf } from '../lib/record.mjs';
import { conditionRow, codeMatches } from './conditions.mjs';
import { ToolError } from '../lib/client.mjs';

const DAY = 864e5;
const dayMs = (s) => { const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T23:59:59.999Z` : s); if (!Number.isFinite(t)) throw new ToolError(400, `as_of must be "YYYY-MM-DD" or an ISO time, got "${s}"`); return t; };
const cmp = (op, v, t) => ({ '>': v > t, '>=': v >= t, '<': v < t, '<=': v <= t }[op || '>=']);

/** A window stated in a criterion's own text ("within the last 30 days"), else null. */
export function windowFromText(text) {
  const m = /(?:within|from|in) (?:the )?(?:last|past|previous) (\d+) (day|week|month)s?/i.exec(String(text || ''));
  if (!m) return null;
  const n = Number(m[1]); return { days: m[2].toLowerCase() === 'week' ? n * 7 : m[2].toLowerCase() === 'month' ? n * 30 : n, phrase: m[0] };
}

/** Latest numeric row at or before asOf (and inside the window if any); also says what was excluded and why. */
export function pickLatest(rows, asOf, windowDays) {
  const num = rows.filter((r) => typeof r.value === 'number' && r._ms != null).sort((a, b) => b._ms - a._ms);
  const later = num.filter((r) => r._ms > asOf);
  const upTo = num.filter((r) => r._ms <= asOf);
  const inWin = windowDays ? upTo.filter((r) => r._ms >= asOf - windowDays * DAY) : upTo;
  return { chosen: inWin[0] || null, later_excluded: later.length, outside_window: upTo.length - inWin.length, latest_before_window: windowDays && !inWin.length ? upTo[0] || null : null };
}

const ev = (r) => (r ? { value: r.value, unit: r.unit, date: r.time, observation: r.id, name: r.name, code: r.code } : null);
const IRON = /^iron\b|serum iron/i; const TIBC = /tibc|iron binding/i;
const BP_CODES = ['8480-6', '8462-6', '85354-9', '55284-4'];

/** Transferrin saturation from iron and TIBC on the same draw (same collection minute, or same specimen). */
export function tsatFrom(labs, anchor, asOf) {
  const iron = labs.filter((r) => IRON.test(r.name || '') && !TIBC.test(r.name || '') && typeof r.value === 'number' && r._ms != null && r._ms <= asOf);
  const tibc = labs.filter((r) => TIBC.test(r.name || '') && typeof r.value === 'number' && r._ms != null && r._ms <= asOf);
  const sameDraw = (a, b) => (a.specimen_ref && a.specimen_ref === b.specimen_ref) || a._ms === b._ms;
  const pairs = [];
  for (const i of iron) { const t = tibc.find((x) => sameDraw(i, x)); if (t) pairs.push([i, t]); }
  pairs.sort((a, b) => b[0]._ms - a[0]._ms);
  const pick = anchor ? pairs.find(([i]) => sameDraw(i, anchor)) : pairs[0];
  const sameDayOnly = !pick && anchor ? pairs.find(([i]) => i.time?.slice(0, 10) === anchor.time?.slice(0, 10)) : null;
  const p = pick || sameDayOnly;
  if (!p) return { value: null, note: iron.length && tibc.length ? 'iron and TIBC exist but no pair shares a draw' + (anchor ? ' with the anchor result' : '') : `not computable: ${!iron.length ? 'no serum iron' : 'no TIBC'} result on or before the reference date` };
  const [i, t] = p;
  return { value: Math.round((i.value / t.value) * 1000) / 10, unit: '%', date: i.time, formula: `iron ${i.value} ${i.unit || ''} / TIBC ${t.value} ${t.unit || ''} x 100`, inputs: [ev(i), ev(t)], same_draw_as_anchor: anchor ? Boolean(pick) : null, note: pick ? null : 'same DAY as the anchor result but not the same collection time/specimen: same draw not proven' };
}

/** Cockcroft-Gault from chart data, or the list of missing inputs. Never guesses weight, age or sex. */
export function crclFrom(p, labs, c, asOf, windowDays) {
  const cr = pickLatest(labs.filter((r) => /^creatinine\b/i.test(r.name || '') && !/urine|clearance|kinase/i.test(`${r.name} ${r.specimen}`)), asOf, windowDays);
  const wts = c.of('Observation').filter((o) => codes(o.code).some((k) => ['29463-7', '3141-9'].includes(k.code)) || /body weight|^weight/i.test(display(o.code) || '')).map((o) => ({ value: o.valueQuantity?.value, unit: o.valueQuantity?.unit, _ms: timeInfo(o.effectiveDateTime)?.ms, date: shown(o.effectiveDateTime), id: `Observation/${o.id}` })).filter((w) => typeof w.value === 'number' && w._ms != null && w._ms <= asOf).sort((a, b) => b._ms - a._ms);
  const w = wts[0] || null; const kg = w ? (/lb/i.test(w.unit || '') ? w.value * 0.4536 : w.value) : null;
  const age = p.birthDate ? Math.floor((asOf - Date.parse(p.birthDate)) / (365.25 * 864e5)) : null;
  const sex = p.gender || null;
  const missing = [];
  if (!cr.chosen) missing.push(`serum creatinine${windowDays ? ` within ${windowDays} days` : ''}`);
  if (kg == null) missing.push('body weight');
  if (age == null) missing.push('date of birth / age');
  if (!['male', 'female'].includes(sex)) missing.push('sex');
  const scr = cr.chosen ? (/umol|µmol/i.test(cr.chosen.unit || '') ? cr.chosen.value / 88.4 : cr.chosen.value) : null;
  const value = missing.length ? null : Math.round((((140 - age) * kg) / (72 * scr)) * (sex === 'female' ? 0.85 : 1) * 10) / 10;
  return { value, unit: 'mL/min', formula: 'Cockcroft-Gault: (140 - age) x weight kg / (72 x creatinine mg/dL), x 0.85 if female', inputs: { creatinine: cr.chosen ? ev(cr.chosen) : null, weight: w ? { value: w.value, unit: w.unit, date: w.date, observation: w.id } : null, age, sex }, missing };
}

export default [{
  name: 'payer.policy_check',
  description: 'For one patient and one service code (HCPCS/CPT): the plan on file, whether that plan needs prior authorization, the plan\'s coverage policy (id, version, source) and, per criterion, the chart evidence AS OF a reference date — value, unit, date and source Observation id; windows stated in the criterion text applied (e.g. "within the last 30 days"); results after as_of excluded and counted; transferrin saturation computed from iron/TIBC on the same draw with the inputs shown; criteria the policy leaves to a person returned as needs_person with related evidence (e.g. hypertension codes and every blood-pressure reading, or "no readings found"). Also lists the signed notes that the Send-records dialog can attach and the Observation ids that support each value. Read-only: it never answers the plan\'s questions, submits, attaches or decides anything.',
  annotations: { readOnlyHint: true },
  friction: ['F45', 'F46', 'F47', 'F48', 'F49', 'F50'],
  inputSchema: {
    type: 'object', required: ['patient', 'service_code'],
    properties: {
      patient: { type: 'string', description: 'MRN or Patient id' },
      service_code: { type: 'string', description: 'HCPCS or CPT code of the service, e.g. "CPT-CODE"' },
      as_of: { type: 'string', description: 'Reference "today" (YYYY-MM-DD = end of that day, or ISO time). Default: the current time. Results after it are excluded and counted.' },
      diagnoses: { type: 'array', items: { type: 'string' }, description: 'ICD-10-CM codes you intend to send. Default: none given -> diagnosis criteria are checked against the chart problem list and the matching codes are listed.' },
      bp_window_days: { type: 'integer', description: 'Look-back for the blood-pressure summary. Default 30.' },
      bp_thresholds: { type: 'object', properties: { systolic: { type: 'number' }, diastolic: { type: 'number' } }, description: 'Counting thresholds for the BP summary. Default systolic 140, diastolic 90. Counts only; no classification.' },
      window_days: { type: 'integer', description: 'Override the look-back window for value criteria. Default: the window stated in each criterion text; none if the text states none.' },
    },
  },
  example: { patient: 'MRN-0001', service_code: 'CPT-CODE', as_of: 'YYYY-MM-DD' },
  async run(args, { api, cache }) {
    if (!args.service_code) throw new ToolError(400, 'service_code is required');
    const p = await resolvePatient(api, args.patient);
    const c = await chart(api, p.id, cache);
    // Default reference time: the latest clinical timestamp in this chart (charts may be date-shifted, so wall-clock "now" can be years away).
    const lastMs = Math.max(-Infinity, ...c.of('Observation').map((o) => timeInfo(o.effectiveDateTime || o.issued)?.ms).filter((x) => x != null));
    const asOf = args.as_of ? dayMs(args.as_of) : Number.isFinite(lastMs) ? lastMs : Date.now();
    const asOfShown = args.as_of ? `${args.as_of}${/^\d{4}-\d{2}-\d{2}$/.test(args.as_of) ? ' (end of day)' : ''}` : `${shown(new Date(asOf).toISOString())} (default: the latest observation in this chart; pass as_of, e.g. the planned date of service, to change)`;
    const code = String(args.service_code).trim().toUpperCase();
    const caveats = [];

    // Plan + need: the desk's own check (a calculation; it records nothing).
    let need = null;
    try { need = await api.post('/api/ins/auth/need', { patient: p.id, services: [{ code }], serviceDate: new Date(asOf).toISOString().slice(0, 10) }); }
    catch (e) { caveats.push(`authorization-need check unavailable for this role (${e.status}): ${e.message}`); }
    let policies = [];
    try { const r = await api.get('/api/ins/policies', { code }); policies = (Array.isArray(r) ? r : r?.items || []).filter((x) => x.usable !== false); }
    catch (e) { caveats.push(`policy library unavailable (${e.status}): ${e.message}`); }
    const policy = (need?.policy && policies.find((x) => x.id === need.policy.id)) || policies.find((x) => (x.appliesTo || []).some((a) => String(a.code).toUpperCase() === code)) || null;
    if (policies.length > 1) caveats.push(`${policies.length} usable policies mention ${code}; using ${policy?.id} (the one the need check named, else the first).`);

    const labs = c.of('Observation').filter((o) => hasCategory(o, 'laboratory') && !['cancelled', 'entered-in-error'].includes(o.status)).map((o) => labRow(o, c));
    const conds = c.of('Condition').map((r) => conditionRow(r, c));
    const anchors = {};
    const criteria = [];
    for (const cr of policy?.criteria || []) {
      const e = cr.evidence || {}; const base = { id: cr.id, text: cr.text, evidence_kind: e.kind || 'judgement' };
      if (e.kind === 'diagnosis') {
        const sent = (args.diagnoses || []).map((d) => String(d).toUpperCase());
        const chartHits = conds.filter((r) => (e.codes || []).some((s) => codeMatches(r, s)));
        const sentHit = sent.find((d) => (e.codes || []).some((s) => d.replace('.', '').startsWith(String(s).replace('.', '').toUpperCase())));
        criteria.push({ ...base, status: sentHit || (!sent.length && chartHits.length) ? 'met' : sent.length ? 'not-met' : 'unknown', ...(!sent.length && !chartHits.length ? { notes: ['no matching code on the chart problem list: not documented (pass diagnoses to check the codes you will send)'] } : {}), basis: sent.length ? `diagnoses you will send: ${sent.join(', ')}` : 'chart problem list (no diagnoses argument given)', value: sentHit || [...new Set(chartHits.flatMap((r) => r.codes.map((k) => k.code)))].join(', ') || null, chart_conditions: chartHits.map((r) => ({ name: r.name, codes: r.codes.map((k) => k.code), clinical_status: r.clinical_status, recorded: r.recorded, id: r.id })), rule: `ICD-10-CM starts with ${(e.codes || []).join(' or ')}` });
        continue;
      }
      if (e.kind === 'value') {
        const win = args.window_days ? { days: args.window_days, phrase: `window_days=${args.window_days} (override)` } : windowFromText(cr.text);
        const rows = labs.filter((r) => String(r.code) === String(e.code));
        const pk = pickLatest(rows, asOf, win?.days);
        const v = pk.chosen; if (v) anchors[cr.id] = v;
        const notes = [];
        if (!rows.length) notes.push(`no result with code ${e.code} in the chart: not documented (not the same as normal)`);
        if (pk.later_excluded) notes.push(`${pk.later_excluded} result(s) after the reference date excluded`);
        if (pk.outside_window) notes.push(`${pk.outside_window} earlier result(s) outside the ${win.days}-day window ignored`);
        if (pk.latest_before_window) notes.push(`latest result before the window: ${pk.latest_before_window.value} ${pk.latest_before_window.unit || ''} on ${pk.latest_before_window.time}`);
        criteria.push({ ...base, status: v ? (cmp(e.op, v.value, e.threshold) ? 'met' : 'not-met') : 'unknown', rule: `${e.op || '>='} ${e.threshold}, lab code ${e.code}`, window: win ? `${win.days} days before the reference date (from "${win.phrase}")` : 'none stated: latest result on or before the reference date', ...ev(v), notes });
        continue;
      }
      // Left to a person by the policy: gather related evidence, never answer.
      const related = {}; const t = norm(cr.text);
      if (/transferrin saturation|tsat/.test(t)) {
        const anchor = /ferritin/.test(t) ? anchors.ferritin || Object.values(anchors).find((r) => /ferritin/i.test(r.name || '')) : null;
        related.computed = tsatFrom(labs, anchor, asOf);
        const thr = /at least (\d+(?:\.\d+)?)\s*%/i.exec(cr.text); if (thr && related.computed.value != null) related.computed.meets_stated_threshold = related.computed.value >= Number(thr[1]);
      }
      if (/hypertension|blood pressure/.test(t)) {
        related.hypertension_conditions = conds.filter((r) => r.codes.some((k) => /^I1[0-6]/.test(String(k.code).toUpperCase())) || /hypertens/i.test(r.name)).map((r) => ({ name: r.name, codes: r.codes.map((k) => k.code), clinical_status: r.clinical_status, recorded: r.recorded, id: r.id }));
        const bp = c.of('Observation').filter((o) => codes(o.code).some((k) => BP_CODES.includes(k.code)) || /blood pressure|systolic|diastolic/i.test(display(o.code) || ''));
        const bpRows = bp.map((o) => { const comp = (o.component || []).map((x) => `${display(x.code)} ${x.valueQuantity?.value ?? ''}`).join(', '); const ms = timeInfo(o.effectiveDateTime)?.ms; return { date: shown(o.effectiveDateTime), name: display(o.code) || null, value: o.valueQuantity?.value ?? (comp || null), unit: o.valueQuantity?.unit ?? 'mmHg', observation: `Observation/${o.id}`, _ms: ms }; }).filter((r) => r._ms == null || r._ms <= asOf).sort((a, b) => (b._ms ?? 0) - (a._ms ?? 0));
        related.blood_pressure_readings = bpRows.slice(0, 20).map(({ _ms, ...r }) => r);
        const sysT = args.bp_thresholds?.systolic ?? 140; const diaT = args.bp_thresholds?.diastolic ?? 90; const winD = args.bp_window_days ?? 30;
        const flat = bp.flatMap((o) => { const ms = timeInfo(o.effectiveDateTime)?.ms; const parts = o.component?.length ? o.component.map((x) => ({ name: display(x.code), value: x.valueQuantity?.value })) : [{ name: display(o.code), value: o.valueQuantity?.value }]; return parts.map((x) => ({ ...x, _ms: ms })); }).filter((r) => r._ms != null && r._ms <= asOf);
        const recent = flat.filter((r) => r._ms >= asOf - winD * DAY && typeof r.value === 'number');
        const isSys = (r) => /systolic/i.test(r.name || ''); const isDia = (r) => /diastolic/i.test(r.name || '');
        const sys = recent.filter(isSys); const dia = recent.filter(isDia);
        related.blood_pressure_summary = { window: `${winD} days before the reference date (default 30; bp_window_days to change)`, thresholds: `systolic >= ${sysT}, diastolic >= ${diaT} (defaults; bp_thresholds to change) — a count for the reader, not a diagnosis of uncontrolled hypertension`,
          systolic: sys.length ? { n: sys.length, min: Math.min(...sys.map((r) => r.value)), max: Math.max(...sys.map((r) => r.value)), at_or_above_threshold: sys.filter((r) => r.value >= sysT).length } : 'no systolic readings in window',
          diastolic: dia.length ? { n: dia.length, min: Math.min(...dia.map((r) => r.value)), max: Math.max(...dia.map((r) => r.value)), at_or_above_threshold: dia.filter((r) => r.value >= diaT).length } : 'no diastolic readings in window',
          other_readings: recent.length - sys.length - dia.length, latest_reading: bpRows[0]?.date ?? null };
        related.blood_pressure_note = bpRows.length ? `${bpRows.length} reading(s) on or before the reference date (latest 20 shown)` : 'NO blood-pressure readings in the chart on or before the reference date: control is not documented either way';
      }
      if (/creatinine clearance|cockcroft|crcl/.test(t)) related.creatinine_clearance = crclFrom(p, labs, c, asOf, windowFromText(cr.text)?.days ?? null);
      const condTopic = /cirrhosis|child.pugh|liver/.test(t) ? { label: 'liver disease / cirrhosis', re: /^(K7[0-6]|I85|K72)/, name: /cirrho|hepat|liver/i } : /bleed|haemorrhag|hemorrhag/.test(t) ? { label: 'bleeding', re: /^(K92[012]|K625|R58|I6[012]|D62|R04|R31|K2[5-8]\d?[0246])/, name: /bleed|haemorrh|hemorrh/i } : null;
      if (condTopic) { const hits = conds.filter((r) => r.codes.some((k) => condTopic.re.test(String(k.code).replace('.', '').toUpperCase())) || condTopic.name.test(r.name)); related.conditions = { topic: condTopic.label, found: hits.map((r) => ({ name: r.name, codes: r.codes.map((k) => k.code), id: r.id })), note: hits.length ? `${hits.length} related condition(s) coded` : `no ${condTopic.label} condition coded: not documented either way` }; }
      criteria.push({ ...base, status: 'needs_person', why: e.kind === 'answer' ? 'the policy asks a person to answer this question' : 'judgement criterion: not checkable automatically', related_evidence: related });
    }

    const notes = c.of('DocumentReference').filter((d) => (d.docStatus || 'final') !== 'preliminary').map((d) => ({ id: `DocumentReference/${d.id}`, title: d.type?.text || d.description || 'Note', date: shown(d.date), status: d.docStatus || 'final' }));
    const drafts = c.of('DocumentReference').filter((d) => d.docStatus === 'preliminary').length;
    const supportObs = criteria.flatMap((k) => [k.observation, ...(k.related_evidence?.computed?.inputs || []).map((x) => x?.observation)]).filter(Boolean);
    const met = criteria.filter((k) => k.status === 'met').length;
    return {
      patient: { mrn: mrnOf(p), id: p.id, name: display(p.name?.[0] ? { text: p.name[0].text || [...(p.name[0].given || []), p.name[0].family].filter(Boolean).join(' ') } : null) || null },
      service_code: code, as_of: asOfShown,
      plan: need ? { id: need.plan ?? null, name: need.planName ?? null } : null,
      authorization_needed: need ? Boolean(need.needed) : null, need_reason: need?.why || need?.note || null,
      policy: policy ? { id: policy.id, version: policy.version, title: policy.title, source: policy.source ?? null, required_documents: policy.requiredDocuments || [] } : null,
      criteria,
      summary: policy ? `${met} of ${criteria.length} criteria met by chart data; ${criteria.filter((k) => k.status === 'not-met').map((k) => k.id).join(', ') || 'none'} not met; ${criteria.filter((k) => k.status === 'unknown').map((k) => k.id).join(', ') || 'none'} unknown (no data); ${criteria.filter((k) => k.status === 'needs_person').map((k) => k.id).join(', ') || 'none'} need a person.` : `No usable policy found for ${code}.`,
      attachable_signed_notes: notes,
      attach_note: notes.length ? 'The desk\'s Send-records dialog attaches signed notes only.' : `No signed notes${drafts ? ` (${drafts} draft(s) exist)` : ''}: the desk can attach nothing, and a request with no records is pended for "clinical records supporting the request". Sign a note that cites the values first.`,
      supporting_observations: [...new Set(supportObs)],
      not_documented: criteria.flatMap((k) => {
        const out = [];
        if (k.status === 'unknown') out.push(`${k.id}: ${k.text} — not documented`);
        const r = k.related_evidence || {};
        if (r.creatinine_clearance?.missing?.length) out.push(`${k.id}: ${r.creatinine_clearance.missing.join(', ')} — not documented`);
        if (r.computed && r.computed.value == null) out.push(`${k.id}: ${r.computed.note}`);
        if (r.conditions && !r.conditions.found.length) out.push(`${k.id}: ${r.conditions.topic} — not documented (no coded condition; not the same as absent)`);
        if (r.blood_pressure_readings && !r.blood_pressure_readings.length) out.push(`${k.id}: blood pressure — not documented`);
        return out;
      }),
      labs_to_order: [...new Map(criteria.flatMap((k) => [
        ...(k.status === 'unknown' && k.evidence_kind === 'value' ? [{ test: (k.text.split(/ (?:of|at least|below|above)/)[0] || k.id).trim(), lab_code: k.rule?.match(/lab code (\S+)/)?.[1] || null, for: k.id }] : []),
        ...((k.related_evidence?.creatinine_clearance?.missing || []).filter((m) => /creatinine/i.test(m)).map(() => ({ test: 'Creatinine (serum)', lab_code: null, for: k.id }))),
        ...(k.related_evidence?.computed && k.related_evidence.computed.value == null ? [{ test: 'Iron and TIBC (same draw)', lab_code: null, for: k.id }] : []),
      ]).map((x) => [x.test, x])).values()],
      caveats: [...caveats, 'Read-only. Statuses here are evidence checks, not a coverage decision; only the insurer decides.'],
    };
  },
}];
