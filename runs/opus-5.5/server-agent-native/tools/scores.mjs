import { resolvePatient, chart, labRow, adminRow, hasCategory, norm, numericValue, shown, parseTime, inputOffset, strip, zoneNote } from '../lib/record.mjs';
import { conditionRow, codeMatches } from './conditions.mjs';
import { ToolError } from '../lib/client.mjs';
import { drugMatcher } from './meds_exposure.mjs';

const H = 3600000; const D = 24 * H;
const isBlood = (r) => /blood|serum|plasma/.test(norm(r.specimen)) || r.specimen === 'not recorded';
// Analyte selectors (exact names first; explicit so the choice is visible in output).
const SEL = {
  creatinine: (r) => norm(r.name) === 'creatinine' && isBlood(r),
  acr: (r) => /albumin\s*\/?\s*creatinine/i.test(r.name) && /urine/i.test(`${r.specimen} ${r.name}`),
  bilirubin: (r) => /^bilirubin,? total$/.test(r.name.toLowerCase().trim()) && isBlood(r),
  albumin: (r) => norm(r.name) === 'albumin' && isBlood(r),
  inr: (r) => /^inr/i.test(r.name.trim()),
};
const num = (r) => numericValue(r.value).value;
const brief = (r) => (r ? { value: r.value, unit: r.unit, time: r.time, id: r.id, name: r.name, specimen: r.specimen } : null);
const encRow = (e) => ({ id: `Encounter/${e.id}`, class: e.class?.code || null, start: shown(e.period?.start), end: shown(e.period?.end), _s: Date.parse(e.period?.start), _e: e.period?.end ? Date.parse(e.period.end) : null, part_of: e.partOf?.reference || null, admit_source: e.hospitalization?.admitSource?.text || e.hospitalization?.admitSource?.coding?.[0]?.code || null });
const INPT = ['ACUTE', 'IMP', 'OBSENC'];
/** Encounters with their admission (root of the partOf chain) and children. Admission = a root encounter with child segments or an inpatient class. */
export function encounterModel(c) {
  const encs = c.of('Encounter').map(encRow).sort((a, b) => a._s - b._s);
  const by = new Map(encs.map((e) => [e.id, e]));
  const rootOf = (e) => { let x = e; for (let i = 0; i < 10 && x.part_of && by.get(x.part_of); i++) x = by.get(x.part_of); return x; };
  for (const e of encs) { e.root = rootOf(e).id; }
  for (const e of encs) e.children = encs.filter((k) => k.root === e.id && k.id !== e.id).map((k) => k.id);
  const admissions = encs.filter((e) => !e.part_of && (e.children.length || INPT.includes(e.class)));
  return { encs, by, admissions, rootOf };
}
const encLabel = (e) => `${e.class} ${e.start} -> ${e.end || '?'}${e.part_of ? ' (segment)' : ''}`;
const inEnc = (r, enc, model) => (r._ms >= enc._s && r._ms <= (enc._e ?? Infinity)) || (r.encounter && (r.encounter === enc.id || model.by.get(r.encounter)?.root === enc.id && !enc.part_of));
const pubEnc = (e) => (e ? { id: e.id, class: e.class, start: e.start, end: e.end, level: e.part_of ? 'segment (partOf ' + e.part_of + ')' : 'admission / top-level', segments: e.children?.length ?? 0 } : null);
const ageAt = (birth, ms) => { const b = new Date(`${birth}T00:00:00Z`); const d = new Date(ms); let a = d.getUTCFullYear() - b.getUTCFullYear(); if (d.getUTCMonth() < b.getUTCMonth() || (d.getUTCMonth() === b.getUTCMonth() && d.getUTCDate() < b.getUTCDate())) a--; return a; };

export function ckdEpi2021(scr, age, sex) {
  const f = sex === 'female'; const k = f ? 0.7 : 0.9; const a = f ? -0.241 : -0.302;
  return 142 * Math.min(scr / k, 1) ** a * Math.max(scr / k, 1) ** -1.2 * 0.9938 ** age * (f ? 1.012 : 1);
}
const gStage = (e) => (e >= 90 ? 'G1' : e >= 60 ? 'G2' : e >= 45 ? 'G3a' : e >= 30 ? 'G3b' : e >= 15 ? 'G4' : 'G5');
const aStage = (acr) => (acr < 30 ? 'A1' : acr <= 300 ? 'A2' : 'A3');

function ckd(args, ctx) {
  const { labs, p, off, notes } = ctx;
  const acrs = labs.filter(SEL.acr).filter((r) => num(r) !== null).sort((a, b) => a._ms - b._ms);
  if (!acrs.length) return { result: 'cannot-determine', missing: ['urine albumin/creatinine ratio'], notes };
  const at = args.acr_time ? parseTime(args.acr_time, off) : null;
  const acr = at !== null ? acrs.slice().sort((a, b) => Math.abs(a._ms - at) - Math.abs(b._ms - at))[0] : acrs[acrs.length - 1];
  if (at === null) notes.push(`Using the MOST RECENT urine ACR of ${acrs.length} (pass acr_time to pick another).`);
  const win = (Number(args.window_days) || 2) * D;
  const cands = labs.filter(SEL.creatinine).filter((r) => num(r) !== null && Math.abs(r._ms - acr._ms) <= win).sort((a, b) => Math.abs(a._ms - acr._ms) - Math.abs(b._ms - acr._ms));
  if (!cands.length) return { result: 'cannot-determine', acr: brief(acr), missing: [`serum creatinine within ${win / D} days of the ACR`], notes };
  const cr = cands[0];
  if (!p.birthDate || !['male', 'female'].includes(p.gender)) return { result: 'cannot-determine', missing: ['birth date or sex'], notes };
  const age = ageAt(p.birthDate, cr._ms);
  const egfr = ckdEpi2021(num(cr), age, p.gender);
  const g = gStage(egfr); const a = aStage(num(acr));
  if (Math.abs(egfr - [90, 60, 45, 30, 15].reduce((b, x) => (Math.abs(egfr - x) < Math.abs(egfr - b) ? x : b), 999)) < 1) notes.push('eGFR is within 1 of a G-stage boundary: check rounding.');
  return { egfr: Math.round(egfr * 10) / 10, egfr_rounded: Math.round(egfr), G: g, A: a, inputs: { acr: brief(acr), creatinine: brief(cr), creatinine_candidates_within_window: cands.length, other_candidates: cands.slice(1, 4).map(brief), age_at_creatinine: age, sex: p.gender },
    formula: 'CKD-EPI 2021 race-free: 142 x min(Scr/k,1)^a x max(Scr/k,1)^-1.200 x 0.9938^age [x1.012 female]; k=0.7 F/0.9 M, a=-0.241 F/-0.302 M', notes };
}

function kdigo(args, ctx) {
  const { labs, c, off, notes } = ctx;
  const model = encounterModel(c); const encs = model.encs;
  const level = args.encounter_level || 'admission';
  let enc = null; let anchor = null;
  if (args.encounter) enc = encs.find((e) => e.id.endsWith(String(args.encounter).replace(/^Encounter\//, ''))) || null;
  else if (args.anchor_medication) {
    const dm = drugMatcher(args.anchor_medication);
    let admins = c.of('MedicationAdministration').map((a) => adminRow(a, c)).filter((a) => dm.hit(a) && (!a.status || ['completed', 'in-progress'].includes(a.status))).sort((a, b) => a._ms - b._ms);
    const n0 = admins.length;
    if (args.route) {
      const rt = norm(args.route);
      const known = admins.filter((a) => a.route); const unknown = admins.filter((a) => !a.route);
      const ok = known.filter((a) => norm(a.route).includes(rt) || (rt === 'iv' && /intravenous/.test(norm(a.route))));
      if (unknown.length) notes.push(`${unknown.length} of ${n0} "${args.anchor_medication}" administrations have NO route recorded${unknown.some((a) => a.source === 'ICU input record') ? ' (ICU input records: route is usually implicit IV)' : ''}; they are ${args.route_unknown === 'exclude' ? 'excluded' : 'kept'} (route_unknown:"${args.route_unknown || 'include'}").`);
      admins = [...ok, ...(args.route_unknown === 'exclude' ? [] : unknown)].sort((a, b) => a._ms - b._ms);
    }
    anchor = admins[0] || null;
    if (!anchor) return { result: 'cannot-determine', missing: [`administration of "${args.anchor_medication}"${args.route ? ` by route ${args.route}` : ''}`], notes };
    const containing = encs.filter((e) => e._s <= anchor._ms && (e._e === null || anchor._ms <= e._e));
    const linked = encs.find((e) => anchor.encounter && e.id === anchor.encounter);
    const seg = linked || containing.sort((a, b) => (INPT.includes(b.class) ? 1 : 0) - (INPT.includes(a.class) ? 1 : 0))[0] || null;
    enc = seg && level === 'admission' ? model.rootOf(seg) : seg;
    notes.push(`Anchor administration is ${linked ? 'linked to' : 'inside'} ${seg ? encLabel(seg) : 'no encounter'}${seg && enc !== seg ? `, part of admission ${encLabel(enc)}` : ''}. Using the ${level === 'admission' ? 'ADMISSION (top of the partOf chain)' : 'segment itself'}; pass encounter_level:"${level === 'admission' ? 'segment' : 'admission'}" or encounter to change.${containing.length > 1 ? ` Overlapping encounters at that time: ${containing.map(encLabel).join('; ')}.` : ''}`);
  } else throw new ToolError(400, 'kdigo_aki needs encounter or anchor_medication');
  if (!enc) return { result: 'cannot-determine', missing: ['encounter'], notes };
  const before = Number(args.baseline_days_before ?? 7) * D; const after = Number(args.baseline_hours_after ?? 24) * H;
  const cr = labs.filter(SEL.creatinine).filter((r) => num(r) !== null).sort((a, b) => a._ms - b._ms);
  const base = cr.filter((r) => r._ms >= enc._s - before && r._ms <= enc._s + after);
  if (!base.length) return { result: 'cannot-determine', encounter: pubEnc(enc), missing: ['creatinine in baseline window'], notes };
  const b = base.reduce((m, r) => (num(r) < num(m) ? r : m));
  const endMs = enc._e ?? Infinity;
  const during = cr.filter((r) => inEnc(r, enc, model));
  const stageOf = (v) => { const bv = num(b); return v >= 3 * bv || v >= 4.0 ? 3 : v >= 2 * bv ? 2 : v >= 1.5 * bv || v >= bv + 0.3 ? 1 : 0; };
  const peak = during.reduce((m, r) => (!m || num(r) > num(m) ? r : m), null);
  const top = Math.max(0, ...during.map((r) => stageOf(num(r))));
  const onset = during.find((r) => stageOf(num(r)) === top && top > 0) || null;
  const pre = cr.filter((r) => r._ms < enc._s && r._ms >= enc._s - D && stageOf(num(r)) >= top && top > 0);
  if (pre.length) notes.push(`${pre.length} creatinine value(s) meeting stage ${top} were drawn in the 24 h BEFORE the encounter start (e.g. ${pre[0].value} at ${pre[0].time}); onset reported is the first value INSIDE the encounter.`);
  if (enc._e === null) notes.push('Encounter has no end time: "during" runs to the last result.');
  const wb = labs.filter((r) => /creatinine, whole blood/i.test(r.name) && r._ms >= enc._s && r._ms <= endMs).length;
  if (wb) notes.push(`${wb} "Creatinine, Whole Blood" results in the encounter were not used (serum "Creatinine" only).`);
  return { encounter: pubEnc(enc), anchor_administration: anchor ? strip([anchor])[0] : null, baseline: num(b), baseline_result: brief(b), baseline_window: { from: shown(new Date(enc._s - before).toISOString()), to: shown(new Date(enc._s + after).toISOString()), values: base.length },
    peak: peak ? num(peak) : null, peak_result: brief(peak), stage: top, onset: onset?.time ?? null, onset_result: brief(onset), creatinine_values_in_encounter: during.length,
    rule: 'KDIGO creatinine only: stage 1 >=1.5x baseline or +0.3 mg/dL; stage 2 >=2.0x; stage 3 >=3.0x or >=4.0 mg/dL (48-h/7-day timing windows NOT applied)', notes };
}

function childPugh(args, ctx) {
  const { labs, c, notes } = ctx;
  const model = encounterModel(c); const encs = model.encs;
  let enc; let how;
  if (args.encounter) { enc = encs.find((e) => e.id.endsWith(String(args.encounter).replace(/^Encounter\//, ''))); how = 'caller-specified'; }
  else if (args.encounter_classes) { enc = encs.filter((e) => args.encounter_classes.includes(e.class)).pop(); how = `last encounter of class ${args.encounter_classes.join('/')}`; }
  else { enc = model.admissions[model.admissions.length - 1]; how = 'most recent ADMISSION = top-level encounter with child segments or inpatient class (ACUTE/IMP/OBSENC)'; }
  if (!enc) return { result: 'cannot-determine', missing: ['hospital encounter'], encounters_available: encs.map(encLabel), notes };
  notes.push(`Encounter chosen: ${encLabel(enc)} [${how}]. Other admissions: ${model.admissions.filter((e) => e !== enc).slice(-3).map(encLabel).join('; ') || 'none'}. Override with encounter or encounter_classes.`);
  const pick = (k) => labs.filter(SEL[k]).filter((r) => num(r) !== null && inEnc(r, enc, model)).sort((a, b) => a._ms - b._ms).pop() || null;
  const bili = pick('bilirubin'); const alb = pick('albumin'); const inr = pick('inr');
  const missing = [!bili && 'total bilirubin in encounter', !alb && 'albumin in encounter', !inr && 'INR in encounter'].filter(Boolean);
  const pts = {
    bilirubin: bili ? (num(bili) < 2 ? 1 : num(bili) <= 3 ? 2 : 3) : null,
    albumin: alb ? (num(alb) > 3.5 ? 1 : num(alb) >= 2.8 ? 2 : 3) : null,
    inr: inr ? (num(inr) < 1.7 ? 1 : num(inr) <= 2.3 ? 2 : 3) : null,
  };
  const conds = c.of('Condition').map((r) => conditionRow(r, c));
  const asc = args.ascites_codes || ['R18.x', 'K70.31', '789.59'];
  const enc_codes = args.encephalopathy_codes || ['K72.90', 'K76.82', '572.2'];
  const ascHits = conds.filter((r) => asc.some((s) => codeMatches(r, s)));
  const encHits = conds.filter((r) => enc_codes.some((s) => codeMatches(r, s)));
  pts.ascites = ascHits.length ? 2 : 1; pts.encephalopathy = encHits.length ? 2 : 1;
  const nearby = conds.filter((r) => /enceph|hepatic coma|ascit/i.test(r.name) && !ascHits.includes(r) && !encHits.includes(r));
  if (nearby.length) notes.push(`Related diagnoses NOT matching the given codes (not counted): ${[...new Set(nearby.map((r) => `${r.name} [${r.codes.map((k) => `${k.system} ${k.code}`).join(', ')}]`))].join('; ')}.`);
  const total = missing.length ? null : Object.values(pts).reduce((s, x) => s + x, 0);
  return { encounter: pubEnc(enc), total, class: total === null ? 'cannot-determine' : total <= 6 ? 'A' : total <= 9 ? 'B' : 'C', points: pts, missing,
    inputs: { bilirubin: brief(bili), albumin: brief(alb), inr: brief(inr), ascites_diagnoses: ascHits.map((r) => ({ id: r.id, name: r.name, codes: r.codes })), encephalopathy_diagnoses: encHits.map((r) => ({ id: r.id, name: r.name, codes: r.codes })) },
    rule: `Last bilirubin/albumin/INR inside the encounter (period or linked to it/its segments); ascites 2 pts if any of ${asc.join(', ')} on record else 1; encephalopathy 2 pts if any of ${enc_codes.join(', ')} else 1 (diagnosis-code proxy, not a clinical grade). A 5-6, B 7-9, C 10-15.`, notes };
}

export default [{
  name: 'scores.compute',
  description: 'Compute a rule-based clinical score for one patient from recorded values, showing every input (value, time, source id), the rule, and what is missing: "ckd" (CKD-EPI 2021 eGFR from the creatinine closest to a urine ACR, G1-G5 / A1-A3), "kdigo_aki" (creatinine-only KDIGO baseline/peak/stage/onset for an encounter chosen directly or by the first administration of a drug), "child_pugh" (last labs of the most recent inpatient encounter + diagnosis-code proxies for ascites/encephalopathy). Arithmetic on the record, not a diagnosis.',
  annotations: { readOnlyHint: true },
  friction: ['F15', 'F16', 'F17', 'F18', 'F19'],
  inputSchema: { type: 'object', required: ['patient', 'score'], properties: {
    patient: { type: 'string' }, score: { type: 'string', enum: ['ckd', 'kdigo_aki', 'child_pugh'] },
    acr_time: { type: 'string', description: 'ckd: pick the ACR nearest this time (default most recent)' },
    window_days: { type: 'number', description: 'ckd: max |creatinine - ACR| days (default 2)' },
    encounter: { type: 'string', description: 'kdigo_aki / child_pugh: Encounter id (overrides the default choice)' },
    anchor_medication: { type: 'string', description: 'kdigo_aki: encounter = the one containing the FIRST administration of this drug' },
    route: { type: 'string', description: 'kdigo_aki: route filter for the anchor drug, e.g. IV' },
    route_unknown: { type: 'string', enum: ['include', 'exclude'], description: 'kdigo_aki: administrations without a recorded route (default include, reported)' },
    baseline_days_before: { type: 'number', description: 'kdigo_aki: default 7' }, baseline_hours_after: { type: 'number', description: 'kdigo_aki: default 24' },
    encounter_classes: { type: 'array', items: { type: 'string' }, description: 'child_pugh: instead of the default (most recent admission = top-level encounter with segments or inpatient class), use the last encounter of these classes' },
    encounter_level: { type: 'string', enum: ['admission', 'segment'], description: 'kdigo_aki: anchor encounter = the whole admission (default) or the segment the administration is linked to (e.g. ICU stay)' },
    ascites_codes: { type: 'array', items: { type: 'string' } }, encephalopathy_codes: { type: 'array', items: { type: 'string' } },
  } },
  example: { patient: 'MRN-0001', score: 'kdigo_aki', anchor_medication: 'drug name', route: 'IV' },
  async run(args, { api, cache }) {
    const p = await resolvePatient(api, args.patient);
    const c = await chart(api, p.id, cache);
    const labs = c.of('Observation').filter((o) => hasCategory(o, 'laboratory') && !['cancelled', 'entered-in-error'].includes(o.status)).map((o) => labRow(o, c)).filter((r) => r._ms !== null);
    const ctx = { labs, c, p, off: inputOffset(c.offset), notes: [] };
    const fn = { ckd, kdigo_aki: kdigo, child_pugh: childPugh }[args.score];
    if (!fn) throw new ToolError(400, 'score must be one of ckd, kdigo_aki, child_pugh');
    return { patient: { id: p.id, mrn: args.patient, birthDate: p.birthDate ?? null, sex: p.gender ?? null }, score: args.score, ...fn(args, ctx), caveat: 'Rule arithmetic on recorded values; verify inputs before clinical use.', time_zone: zoneNote() };
  },
}];
