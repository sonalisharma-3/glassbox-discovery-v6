import { resolvePatient, chart, labRow, hasCategory, norm, numericValue, zoneNote } from '../lib/record.mjs';
import { ToolError } from '../lib/client.mjs';

// Analyte families, matched on the test name (specimen decides fluid vs serum).
const IS = {
  protein: (n) => /\bprotein\b/.test(n) && /\btotal\b/.test(n),
  ldh: (n) => /lactate dehydrogenase|\bldh?\b/.test(n),
  albumin: (n) => /\balbumin\b/.test(n) && !/creatinine|micro|globulin/.test(n),
};
const fluidOf = (r) => {
  const s = norm(`${r.specimen} ${r.name}`);
  if (/pleural/.test(s)) return 'pleural';
  if (/ascites|ascitic|peritoneal/.test(s)) return 'ascites';
  return null;
};
const isSerum = (r) => /blood|serum|plasma/.test(norm(r.specimen)) && !fluidOf(r);
const round = (x, d = 2) => (x === null || x === undefined ? null : Math.round(x * 10 ** d) / 10 ** d);
const val = (r) => (r ? { ...numericValue(r.value), unit: r.unit, time: r.time, id: r.id, name: r.name, specimen: r.specimen } : null);

function closest(rows, t, windowMs) {
  const c = rows.filter((r) => r._ms !== null && Math.abs(r._ms - t) <= windowMs)
    .sort((a, b) => Math.abs(a._ms - t) - Math.abs(b._ms - t) || a._ms - b._ms);
  return { pick: c[0] || null, candidates: c.length, tie: c.length > 1 && Math.abs(c[0]._ms - t) === Math.abs(c[1]._ms - t) };
}
function ratio(num, den) {
  if (!num || !den || num.value === null || den.value === null || !den.value) return { value: null, bound: null };
  const v = num.value / den.value;
  const nq = num.qualifier; const dq = den.qualifier;
  if (nq === '=' && dq === '=') return { value: round(v), bound: '=' };
  // censored: report as bound when direction is determinable
  if ((nq === '<' || nq === '<=') && dq === '=') return { value: round(v), bound: '<' };
  if ((nq === '>' || nq === '>=') && dq === '=') return { value: round(v), bound: '>' };
  return { value: round(v), bound: 'indeterminate (both values censored)' };
}

export default [{
  name: 'labs.fluid_criteria',
  description: "Body-fluid chemistry for one or more patients: finds EVERY pleural and ascitic fluid sample, pairs it with the closest serum draw within a window (default 24 h), and computes Light's criteria (protein ratio, LDH ratio, fluid LDH vs 2/3 of the serum LDH upper reference limit) and the serum-ascites albumin gradient (SAAG). Shows every input value with time and source id, lists what is missing, and handles censored results such as 'LESS THAN 1.0' as bounds. Arithmetic only: classification follows the stated rule and is not a diagnosis.",
  annotations: { readOnlyHint: true },
  friction: ['F8', 'F9', 'F10', 'F11'],
  inputSchema: {
    type: 'object', required: ['patients'],
    properties: {
      patients: { type: 'array', items: { type: 'string' }, description: 'MRNs or Patient ids' },
      fluid: { type: 'string', enum: ['pleural', 'ascites', 'both'], description: 'default both' },
      window_hours: { type: 'number', description: 'Max |serum time - fluid time| (default 24)' },
      require_both_ratios: { type: 'boolean', description: "Default true: Light's classification needs both the protein and LDH ratios; otherwise cannot-determine (with partial criteria shown). false = classify exudate if ANY computable criterion is met." },
      saag_threshold: { type: 'number', description: 'Portal-hypertension threshold in g/dL (default 1.1, SAAG >= threshold)' },
    },
  },
  example: { patients: ['MRN-0001', 'MRN-0002'], fluid: 'both', window_hours: 24 },
  async run(args, { api, cache }) {
    const list = args.patients || (args.patient ? [args.patient] : []);
    if (!list.length) throw new ToolError(400, 'patients is required');
    const fluid = args.fluid || 'both';
    const win = (Number(args.window_hours) || 24) * 3600000;
    const strict = args.require_both_ratios !== false;
    const thr = Number(args.saag_threshold) || 1.1;
    const out = [];
    for (const mrn of list) {
      try {
        const p = await resolvePatient(api, mrn);
        const c = await chart(api, p.id, cache);
        const labs = c.of('Observation').filter((o) => hasCategory(o, 'laboratory') && !['cancelled', 'entered-in-error'].includes(o.status)).map((o) => labRow(o, c));
        const serum = { protein: [], ldh: [], albumin: [] };
        for (const r of labs) if (isSerum(r)) for (const k of Object.keys(IS)) if (IS[k](norm(r.name))) serum[k].push(r);
        // group fluid rows into samples by fluid + collection minute
        const samples = new Map();
        for (const r of labs) {
          const f = fluidOf(r); if (!f || (fluid !== 'both' && fluid !== f)) continue;
          const key = `${f}|${Math.floor((r._ms ?? 0) / 60000)}`;
          if (!samples.has(key)) samples.set(key, { fluid: f, _ms: r._ms, time: r.time, rows: [] });
          samples.get(key).rows.push(r);
        }
        const pleural = []; const ascites = []; const notes = [];
        for (const s of [...samples.values()].sort((a, b) => a._ms - b._ms)) {
          const pick = (k) => s.rows.find((r) => IS[k](norm(r.name))) || null;
          const others = s.rows.filter((r) => !Object.keys(IS).some((k) => IS[k](norm(r.name)))).map((r) => `${r.name}: ${r.value}${r.unit ? ` ${r.unit}` : ''}`);
          if (s.fluid === 'pleural') {
            const fp = val(pick('protein')); const fl = val(pick('ldh'));
            if (!fp && !fl) { pleural.push({ sample_time: s.time, classification: 'cannot-determine', missing: ['pleural total protein', 'pleural LDH'], other_tests_in_sample: others, note: 'Pleural sample without protein or LDH (Light\'s criteria not applicable).' }); continue; }
            const sp = closest(serum.protein, s._ms, win); const sl = closest(serum.ldh, s._ms, win);
            const SP = val(sp.pick); const SL = val(sl.pick);
            const uln = sl.pick?.reference_high ?? null;
            const missing = [];
            if (!fp) missing.push('pleural total protein'); if (!fl) missing.push('pleural LDH');
            if (!SP) missing.push(`serum total protein within ${win / 3600000} h`);
            if (!SL) missing.push(`serum LDH within ${win / 3600000} h`);
            else if (uln === null) missing.push('serum LDH upper reference limit');
            const pr = ratio(fp, SP); const lr = ratio(fl, SL);
            const crit = {
              protein_ratio_gt_0_5: pr.value === null ? null : pr.value > 0.5,
              ldh_ratio_gt_0_6: lr.value === null ? null : lr.value > 0.6,
              pleural_ldh_gt_two_thirds_uln: fl?.value != null && uln !== null ? fl.value > (2 / 3) * uln : null,
            };
            const vals = Object.values(crit);
            let cls;
            if (strict && (crit.protein_ratio_gt_0_5 === null || crit.ldh_ratio_gt_0_6 === null)) cls = 'cannot-determine';
            else if (vals.some((v) => v === true)) cls = 'exudate';
            else if (vals.every((v) => v === false)) cls = 'transudate';
            else cls = 'cannot-determine';
            const nn = [];
            if (sp.tie || sl.tie) nn.push('Two serum draws are equally close; the earlier was used.');
            if (cls === 'cannot-determine' && vals.some((v) => v === true)) nn.push('At least one computable criterion is met (would be exudate if partial criteria are accepted: require_both_ratios:false).');
            if (pr.bound && pr.bound !== '=' || lr.bound && lr.bound !== '=') nn.push('A censored value was used; ratio is a bound.');
            pleural.push({ sample_time: s.time, protein_ratio: pr.value, ldh_ratio: lr.value, classification: cls, criteria: crit, missing,
              inputs: { pleural_protein: fp, pleural_ldh: fl, serum_protein: SP, serum_ldh: SL, serum_ldh_uln: uln, two_thirds_uln: uln === null ? null : round((2 / 3) * uln, 1) },
              serum_candidates_in_window: { protein: sp.candidates, ldh: sl.candidates }, other_tests_in_sample: others, notes: nn });
          } else {
            const fa = val(pick('albumin'));
            if (!fa) { ascites.push({ sample_time: s.time, saag: null, portal_hypertension: 'not applicable', missing: ['ascitic albumin'], other_tests_in_sample: others, note: 'Ascitic sample without albumin: no SAAG for this sample.' }); continue; }
            const sa = closest(serum.albumin, s._ms, win); const SA = val(sa.pick);
            const missing = []; if (!SA) missing.push(`serum albumin within ${win / 3600000} h`);
            if (fa.value === null) missing.push(`numeric ascitic albumin (reported "${fa.text}")`);
            let saag = null; let bound = null; let ph = 'cannot-determine';
            if (SA && SA.value !== null && fa.value !== null) {
              saag = round(SA.value - fa.value);
              bound = fa.qualifier === '<' || fa.qualifier === '<=' ? '>' : fa.qualifier === '>' || fa.qualifier === '>=' ? '<' : '=';
              if (SA.qualifier !== '=') bound = 'indeterminate (serum albumin censored)';
              if (bound === '=' || bound === '>') ph = saag >= thr ? 'yes' : bound === '=' ? 'no' : 'cannot-determine';
              else if (bound === '<') ph = saag < thr ? 'no' : 'cannot-determine';
            }
            ascites.push({ sample_time: s.time, saag, saag_bound: bound, saag_text: saag === null ? null : `${bound === '=' ? '' : bound + ' '}${saag} g/dL`, portal_hypertension: ph, threshold: `SAAG >= ${thr} g/dL`, missing,
              inputs: { ascitic_albumin: fa, serum_albumin: SA }, serum_candidates_in_window: sa.candidates, other_tests_in_sample: others,
              notes: [...(sa.tie ? ['Two serum albumins equally close; the earlier was used.'] : []), ...(bound && bound !== '=' ? [`Ascitic albumin is censored ("${fa.text}"): SAAG is a bound (${bound} ${saag}).`] : [])] });
          }
        }
        if (!pleural.length && fluid !== 'ascites') notes.push(`No pleural fluid results on record (${labs.length} lab results searched by specimen type and test name).`);
        if (!ascites.length && fluid !== 'pleural') notes.push(`No ascitic/peritoneal fluid results on record (${labs.length} lab results searched).`);
        out.push({ mrn, patient_id: p.id, pleural, ascites, notes });
      } catch (e) { out.push({ mrn, error: e.message, status: e.status ?? 500 }); }
    }
    return { patients: out, rules: { window_hours: win / 3600000, closest: 'smallest |serum - fluid| time; ties -> earlier draw', lights: 'exudate if protein ratio > 0.5 or LDH ratio > 0.6 or fluid LDH > 2/3 serum ULN (ULN from the paired serum LDH reference range)', require_both_ratios: strict, saag_threshold: thr },
      caveat: 'Arithmetic on recorded values; not a diagnosis. Check pairing and censored values before acting.', time_zone: zoneNote() };
  },
}];
