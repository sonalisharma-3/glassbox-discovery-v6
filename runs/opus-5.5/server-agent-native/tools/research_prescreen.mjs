// research.prescreen_cohort — read-only, rule-based PRE-SCREEN of a list/range of patients against
// caller-supplied criteria anchored to emergency-department arrival. It reports, per patient and per
// ED visit, which criteria were met, not met (values present but outside the threshold) or NOT
// DOCUMENTED, with the qualifying values, times and record ids. It does not enrol anyone, does not
// decide eligibility for the study team, and sends nothing.
import { resolvePatient, chart, labRow, adminRow, analyteMatch, numericValue, display, codes, shown, timeInfo, norm } from '../lib/record.mjs';
import { conditionRow, codeMatches } from './conditions.mjs';
import { ToolError } from '../lib/client.mjs';

/** Stated reference list used when a medication criterion asks for class "antibacterial". Name stems; extend per call. */
export const ANTIBACTERIAL_TERMS = ['cillin', 'cef', 'ceph', 'penem', 'vancomycin', 'mycin', 'micin', 'floxacin', 'cycline', 'metronidazole', 'linezolid', 'daptomycin', 'aztreonam', 'trimethoprim', 'sulfamethoxazole', 'colistin', 'polymyxin', 'tigecycline', 'clindamycin', 'nitrofurantoin', 'tazobactam', 'sulbactam'];
const NOT_ANTIBACTERIAL = ['amphotericin', 'nystatin', 'mycophenol', 'streptozocin']; // stems that look antibacterial but are not
const IV_WORDS = /\b(iv|intravenous|ivpb|iv push|infusion)\b/i;

export function mrnRange(from, to) {
  const m1 = String(from).match(/^(.*?)(\d+)$/); const m2 = String(to).match(/^(.*?)(\d+)$/);
  if (!m1 || !m2 || m1[1] !== m2[1]) throw new ToolError(400, 'mrn_range needs two MRNs with the same prefix and a numeric tail, e.g. {"from":"MRN-0001","to":"MRN-0099"}');
  const a = Number(m1[2]); const b = Number(m2[2]); const w = m1[2].length;
  if (b < a || b - a > 2000) throw new ToolError(400, 'mrn_range must be ascending and at most 2000 patients');
  return Array.from({ length: b - a + 1 }, (_, i) => `${m1[1]}${String(a + i).padStart(w, '0')}`);
}

const OPS = { '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b, '=': (a, b) => a === b };

/** Route of an administration: recorded route first, else the product name; says which. */
export function routeOf(row) {
  if (row.route) return { route: /intraven|^iv\b/i.test(row.route) ? 'intravenous' : norm(row.route), basis: 'recorded route' };
  if (row.source === 'ICU input record') return { route: 'intravenous', basis: 'implied: ICU input (infusion) record, route field empty' };
  const n = `${row.name} ${row.name_in_record || ''}`;
  if (IV_WORDS.test(n)) return { route: 'intravenous', basis: 'product name' };
  if (/\b(oral|po|tablet|capsule|liquid)\b/i.test(n)) return { route: 'oral', basis: 'product name' };
  return { route: null, basis: 'not recorded' };
}
export function medMatches(row, terms) {
  const n = norm(`${row.name} ${row.name_in_record || ''} ${row.name_from_order || ''}`);
  if (NOT_ANTIBACTERIAL.some((x) => n.includes(x)) && terms === ANTIBACTERIAL_TERMS) return null;
  return terms.find((t) => n.includes(norm(t))) || null;
}

/** Numeric observation rows matching a code or name, expanding components (e.g. a BP panel's systolic). */
export function obsValues(c, crit) {
  const want = (code, name) => (crit.codes || []).includes(code) || (crit.names || []).some((q) => analyteMatch({ name, code }, q) >= 2);
  const out = [];
  for (const o of c.of('Observation')) {
    const t = timeInfo(o.effectiveDateTime || o.effectivePeriod?.start || o.issued); if (!t) continue;
    const top = o.code?.coding || [];
    if (top.some((k) => want(k.code, k.display || display(o.code)))) {
      const nv = numericValue(o.valueQuantity?.value ?? o.valueString);
      if (nv && nv.value !== null) out.push({ id: `Observation/${o.id}`, name: display(o.code), value: nv.value, qualifier: nv.qualifier, unit: o.valueQuantity?.unit ?? null, time: shown(o.effectiveDateTime || o.issued), _ms: t.ms });
    }
    for (const comp of o.component || []) {
      if ((comp.code?.coding || []).some((k) => want(k.code, k.display || display(comp.code))) && typeof comp.valueQuantity?.value === 'number') {
        out.push({ id: `Observation/${o.id}`, name: `${display(comp.code)} (component of ${display(o.code)})`, value: comp.valueQuantity.value, qualifier: '=', unit: comp.valueQuantity.unit ?? null, time: shown(o.effectiveDateTime), _ms: t.ms });
      }
    }
  }
  return out;
}

/** Evaluate one criterion inside [start, end]. */
export function evaluate(c, crit, start, end) {
  const inWin = (ms) => ms !== null && ms >= start && ms <= end;
  if (crit.kind === 'medication') {
    const terms = crit.class === 'antibacterial' ? ANTIBACTERIAL_TERMS : (crit.terms || []);
    const rows = c.of('MedicationAdministration').map((a) => adminRow(a, c)).filter((r) => inWin(r._ms) && !/not-done|entered-in-error|stopped/i.test(r.status || ''));
    const named = rows.map((r) => ({ r, term: medMatches(r, terms), ...routeOf(r) })).filter((x) => x.term);
    const hits = named.filter((x) => !crit.route || x.route === crit.route);
    if (hits.length) return { status: 'met', evidence: hits.slice(0, 3).map((x) => ({ id: x.r.id, name: x.r.name, source: x.r.source, route: x.route, route_basis: x.basis, time: x.r.time, matched_term: x.term })) };
    const unknownRoute = named.filter((x) => !x.route);
    if (crit.route && unknownRoute.length && unknownRoute.length === named.length) return { status: 'not documented', why: `matching drug given but route not recorded (${[...new Set(unknownRoute.map((x) => x.r.name))].slice(0, 4).join(', ')}); a person must check the route`, evidence: unknownRoute.slice(0, 3).map((x) => ({ id: x.r.id, name: x.r.name, source: x.r.source, route: null, route_basis: x.basis, time: x.r.time })) };
    if (named.length) return { status: 'not met', why: `matching drug given but route ${named.map((x) => x.route || 'not recorded').join('/')} (wanted ${crit.route})`, evidence: named.slice(0, 3).map((x) => ({ id: x.r.id, name: x.r.name, route: x.route, route_basis: x.basis, time: x.r.time })) };
    const ordered = c.of('MedicationRequest').filter((m) => { const t = timeInfo(m.authoredOn); return t && inWin(t.ms) && terms.some((x) => norm(display(m.medicationCodeableConcept)).includes(norm(x))); });
    return { status: 'not documented', why: rows.length ? `${rows.length} administrations in the window, none matching the terms` : 'no administrations recorded in the window', ...(rows.length ? { names_in_window: [...new Set(rows.map((r) => r.name))].slice(0, 15) } : {}), ...(ordered.length ? { note: `${ordered.length} matching order(s) in the window but no recorded administration` } : {}) };
  }
  const op = OPS[crit.op]; if (!op) throw new ToolError(400, `criterion "${crit.label || crit.kind}": op must be one of ${Object.keys(OPS).join(' ')}`);
  const vals = obsValues(c, crit).filter((v) => inWin(v._ms));
  if (!vals.length) return { status: 'not documented', why: 'no matching value recorded in the window' };
  const meets = (v) => (v.qualifier === '=' ? op(v.value, crit.value) : v.qualifier.startsWith('<') ? crit.op.startsWith('<') && v.value <= crit.value : crit.op.startsWith('>') && v.value >= crit.value);
  const hits = vals.filter(meets);
  const best = [...vals].sort((a, b) => (crit.op.startsWith('<') ? a.value - b.value : b.value - a.value))[0];
  const strip = ({ _ms, ...v }) => v;
  if (hits.length) return { status: 'met', evidence: [strip(crit.op.startsWith('<') ? hits.sort((a, b) => a.value - b.value)[0] : hits.sort((a, b) => b.value - a.value)[0])], values_in_window: vals.length };
  return { status: 'not met', why: `closest value ${best.value}${best.unit ? ' ' + best.unit : ''} at ${best.time}; needs ${crit.op} ${crit.value}`, values_in_window: vals.length };
}

const edArrivals = (c) => c.of('Encounter').filter((e) => /^(EMER|ER|ED)$/i.test(e.class?.code ?? e.class?.[0]?.code ?? '')).map((e) => ({ id: `Encounter/${e.id}`, iso: e.period?.start, start: timeInfo(e.period?.start) })).filter((e) => e.start?.ms != null).sort((a, b) => a.start.ms - b.start.ms);

export default [{
  name: 'research.prescreen_cohort',
  description: 'Read-only rule-based PRE-SCREEN of many patients (list or MRN range) against criteria you supply, anchored to each emergency-department arrival (EMER encounter start) with a stated window. Criteria: medication administered (named terms or class "antibacterial" from a stated stem list, optional route), lab or vital value with an operator and threshold (codes or names; panel components expanded). Exclusions by diagnosis codes. Per criterion it reports met / not met (value outside threshold) / not documented, with values, times and record ids; lists candidates and near-misses with the failed criterion. It does not enrol, decide eligibility, or send anything.',
  annotations: { readOnlyHint: true },
  friction: ['F79', 'F80', 'F81', 'F82'],
  inputSchema: { type: 'object', required: ['criteria'], properties: {
    mrns: { type: 'array', items: { type: 'string' } },
    mrn_range: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } } },
    window_hours: { type: 'number', description: 'Hours after ED arrival. Default 24.' },
    criteria: { type: 'array', items: { type: 'object', properties: {
      label: { type: 'string' }, kind: { type: 'string', enum: ['medication', 'lab', 'vital'] },
      class: { type: 'string', enum: ['antibacterial'] }, terms: { type: 'array', items: { type: 'string' } }, route: { type: 'string', description: 'e.g. "intravenous"' },
      codes: { type: 'array', items: { type: 'string' } }, names: { type: 'array', items: { type: 'string' } }, op: { type: 'string' }, value: { type: 'number' },
    } } },
    exclude_codes: { type: 'array', items: { type: 'string' }, description: 'Diagnosis code specs (exact with a dot; "X00.x" prefix). Any time on record excludes.' },
    near_miss_limit: { type: 'number', description: 'Default 5.' },
  } },
  example: { mrn_range: { from: 'MRN-0001', to: 'MRN-0010' }, window_hours: 24, criteria: [{ label: 'IV antibacterial', kind: 'medication', class: 'antibacterial', route: 'intravenous' }, { label: 'lab >= N', kind: 'lab', names: ['ANALYTE'], op: '>=', value: 0 }], exclude_codes: ['CODE.x'] },
  async run(args, { api, cache }) {
    if (!args.criteria?.length) throw new ToolError(400, 'criteria is required (no default criteria are assumed)');
    const list = args.mrns?.length ? args.mrns : args.mrn_range ? mrnRange(args.mrn_range.from, args.mrn_range.to) : null;
    if (!list) throw new ToolError(400, 'give mrns or mrn_range');
    const hours = args.window_hours ?? 24; const limit = args.near_miss_limit ?? 5;
    const crits = args.criteria.map((k, i) => ({ ...k, label: k.label || `${k.kind} ${i + 1}` }));
    const patients = []; const notFound = []; const errors = [];
    const one = async (mrn) => {
      let p; try { p = await resolvePatient(api, mrn); } catch (e) { if (e.status === 404) { notFound.push(mrn); return; } errors.push({ mrn, error: e.message, status: e.status }); return; }
      const c = await chart(api, p.id, cache);
      const conds = c.of('Condition').map((r) => conditionRow(r, c));
      const excl = (args.exclude_codes || []).flatMap((s) => conds.filter((r) => codeMatches(r, s)).map((r) => ({ spec: s, id: r.id, codes: r.codes.map((k) => k.code), name: r.name })));
      const visits = edArrivals(c).map((v) => {
        const end = v.start.ms + hours * 3600e3;
        const results = Object.fromEntries(crits.map((k) => [k.label, evaluate(c, k, v.start.ms, end)]));
        return { encounter: v.id, ed_arrival: shown(v.iso), ed_arrival_record_local: v.start.local, met: Object.values(results).filter((r) => r.status === 'met').length, results };
      });
      const best = [...visits].sort((a, b) => b.met - a.met)[0] || null;
      patients.push({ mrn, ed_visits: visits.length, best, all_met_visits: visits.filter((v) => v.met === crits.length), exclusions: excl });
    };
    for (let i = 0; i < list.length; i += 6) await Promise.all(list.slice(i, i + 6).map(one));
    const order = new Map(list.map((m, i) => [m, i])); patients.sort((a, b) => order.get(a.mrn) - order.get(b.mrn));
    const candidates = patients.filter((p) => p.all_met_visits.length && !p.exclusions.length).map((p) => ({ mrn: p.mrn, encounter: p.all_met_visits[0].encounter, ed_arrival: p.all_met_visits[0].ed_arrival, evidence: Object.fromEntries(Object.entries(p.all_met_visits[0].results).map(([k, r]) => [k, r.evidence])), other_qualifying_visits: p.all_met_visits.length - 1,
      route_inferred: Object.values(p.all_met_visits[0].results).some((r) => (r.evidence || []).length && (r.evidence || []).every((e) => /implied/.test(e.route_basis || ''))) }));
    const excluded = patients.filter((p) => p.all_met_visits.length && p.exclusions.length).map((p) => ({ mrn: p.mrn, excluded_by: p.exclusions }));
    const near = patients.filter((p) => p.best && p.best.met < crits.length && p.best.met > 0).sort((a, b) => b.best.met - a.best.met)
      .map((p) => ({ mrn: p.mrn, encounter: p.best.encounter, ed_arrival: p.best.ed_arrival, met: `${p.best.met} of ${crits.length}`, failed: Object.entries(p.best.results).filter(([, r]) => r.status !== 'met').map(([k, r]) => `${k}: ${r.status}${r.why ? ` (${r.why})` : ''}`), failed_detail: Object.fromEntries(Object.entries(p.best.results).filter(([, r]) => r.status !== 'met')), ...(p.exclusions.length ? { also_excluded_by: p.exclusions.map((x) => x.codes.join('/')) } : {}) }));
    return {
      defaults: { window_hours: hours, anchor: 'ED arrival = start of each EMER/ER/ED-class encounter', near_miss_limit: limit, antibacterial_terms: crits.some((k) => k.class === 'antibacterial') ? ANTIBACTERIAL_TERMS : undefined },
      screened: patients.length, not_found: notFound, errors,
      candidates, candidates_resting_on_inferred_route: candidates.filter((x) => x.route_inferred).map((x) => x.mrn), excluded_after_meeting_criteria: excluded,
      near_misses: near.slice(0, limit), near_miss_total: near.length,
      no_ed_visit: patients.filter((p) => !p.ed_visits).map((p) => p.mrn),
      per_patient: patients.map((p) => ({ mrn: p.mrn, ed_visits: p.ed_visits, best_met: p.best ? `${p.best.met} of ${crits.length}` : 'no ED visit', excluded: p.exclusions.length > 0 })),
      caveats: [
        'Pre-screen only: candidates need review by the study team against the full protocol. Nothing was sent or recorded.',
        '"not documented" means no matching record in the window, which is not the same as "did not happen".',
        'Medication matching uses name stems (listed in defaults when class "antibacterial" is used); route comes from the recorded route, else ICU input (infusion) records are taken as intravenous, else the product name; the basis is shown on every row. Route never recorded = "not documented", not "not met".',
        'Exclusion code specs with a dot match exactly; use "X00.x" for a prefix (e.g. to include sub-codes).',
      ],
    };
  },
}];
