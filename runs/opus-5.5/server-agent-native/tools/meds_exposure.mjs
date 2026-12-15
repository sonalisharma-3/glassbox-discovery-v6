import { resolvePatient, chart, adminRow, norm, parseTime, inputOffset, shown, strip, zoneNote } from '../lib/record.mjs';
import { ToolError } from '../lib/client.mjs';

// Generic -> other names and pharmacy formulary-code prefixes seen in MAR records. Stated in every response; extend per call with {name, match:[...]}
export const SYNONYMS = {
  vancomycin: ['vancomycin', 'vanco', 'vanc'],
  'piperacillin-tazobactam': ['piperacillin', 'zosyn', 'zosy', 'pipt'],
  gentamicin: ['gentamicin', 'gent'], tobramycin: ['tobramycin', 'tobr'], amikacin: ['amikacin', 'amik'],
  ketorolac: ['ketorolac', 'toradol', 'keto'], ibuprofen: ['ibuprofen', 'motrin', 'advil', 'ibup'], naproxen: ['naproxen', 'naprosyn', 'aleve', 'napr'],
  lisinopril: ['lisinopril', 'lisi'], enalapril: ['enalapril', 'enalaprilat', 'enal'], captopril: ['captopril', 'capt'],
  losartan: ['losartan', 'cozaar', 'losa'], valsartan: ['valsartan', 'diovan', 'vals'],
  acyclovir: ['acyclovir', 'acyc'], 'amphotericin b': ['amphotericin', 'ambisome', 'abelcet', 'amph'],
  'trimethoprim-sulfamethoxazole': ['trimethoprim', 'sulfameth', 'bactrim', 'septra', 'bact', 'smx'],
  tacrolimus: ['tacrolimus', 'prograf', 'tacr'], cyclosporine: ['cyclosporine', 'neoral', 'sandimmune', 'cycl'],
  'colistin/polymyxin': ['colistin', 'colistimethate', 'polymyxin', 'coli', 'poly'],
  furosemide: ['furosemide', 'lasix', 'furo'], heparin: ['heparin', 'hepa'], insulin: ['insulin', 'insr', 'insn'],
};
const SYN = Object.fromEntries(Object.entries(SYNONYMS).map(([k, v]) => [norm(k), v]));
const CODEISH = /^[A-Z0-9./-]{4,}$/; // e.g. formulary codes like ABCD5I
/** Build a matcher for one drug name over adminRow rows: names (order/record) + formulary-code prefixes from the synonym table. */
export function drugMatcher(name, extra = [], useCodes = true) {
  const key = norm(name);
  const synKey = SYN[key] ? key : Object.keys(SYN).find((k) => k.split(' ')[0] === key.split(' ')[0]);
  const frags = [...new Set([...(synKey ? SYN[synKey] : [key]), ...extra.map(norm)])];
  const nameFr = frags.filter((f) => f.length >= 5 || f === key); const codeFr = useCodes ? frags.filter((f) => f.length < 5 && f !== key) : [];
  const hit = (r) => {
    const names = norm(`${r.name} ${r.name_from_order || ''} ${r.name_in_record || ''}`);
    if (nameFr.some((f) => names.includes(f))) return 'name';
    const code = String(r.name_in_record || '').toLowerCase();
    if (codeFr.some((f) => CODEISH.test(r.name_in_record || '') && code.startsWith(f))) return 'formulary-code prefix';
    return null;
  };
  return { hit, frags, inTable: !!synKey };
}
const parseDrug = (d) => {
  if (typeof d === 'object') return { label: d.name, key: norm(d.name), route: d.route || null, match: (d.match || []).map(norm) };
  const m = String(d).match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  const name = m ? m[1] : String(d); const route = m && /^(iv|po|im|sc|oral|intravenous|topical|inh)/i.test(m[2]) ? m[2] : null;
  return { label: String(d), key: norm(name), route, match: [] };
};
const routeOk = (row, want) => {
  if (!want) return 'ok';
  if (!row.route) return 'unknown';
  const r = norm(row.route); const w = norm(want);
  return r.includes(w) || (w === 'iv' && /intravenous|iv /.test(`${r} `)) || (w === 'intravenous' && /\biv\b/.test(r)) || (w === 'po' && /oral|po/.test(r)) ? 'ok' : 'no';
};

export default [{
  name: 'meds.exposure_window',
  description: 'Which of a list of drugs were ADMINISTERED (MAR + ICU input records; orders alone do not count) in a time window, e.g. the 72 h before an event. For each drug: first administration in the window (time, source record id, record name, route), count, and other matching records; plus which drug came first. Matches names on the order, on the record AND pharmacy formulary-code prefixes (stated synonym table), and lists coded records it could not map so nothing is silently missed.',
  annotations: { readOnlyHint: true },
  friction: ['F21', 'F22', 'F23', 'F13'],
  inputSchema: { type: 'object', required: ['patient', 'drugs'], properties: {
    patient: { type: 'string' },
    drugs: { type: 'array', description: 'Generic names; "name (IV)" adds a route filter; or {name, match:[extra name/code fragments], route}', items: { anyOf: [{ type: 'string' }, { type: 'object' }] } },
    end: { type: 'string', description: 'Window end "YYYY-MM-DD HH:MM" (e.g. the event time)' },
    hours_before: { type: 'number', description: 'Window length before end (default 72)' },
    from: { type: 'string', description: 'Alternative to end/hours_before' }, to: { type: 'string' },
    include_start: { type: 'boolean', description: 'Window start inclusive (default true)' }, include_end: { type: 'boolean', description: 'Window end inclusive (default true)' },
    route_unknown: { type: 'string', enum: ['include', 'exclude'], description: 'When a route filter is given, records without a route (typical of ICU input records) are included and flagged (default) or excluded' },
    use_code_prefixes: { type: 'boolean', description: 'Match formulary-code prefixes from the synonym table (default true)' },
  } },
  example: { patient: 'MRN-0001', drugs: ['drug a (IV)', 'drug b'], end: 'YYYY-MM-DD HH:MM', hours_before: 72 },
  async run(args, { api, cache }) {
    if (!Array.isArray(args.drugs) || !args.drugs.length) throw new ToolError(400, 'drugs (array) is required');
    const p = await resolvePatient(api, args.patient);
    const c = await chart(api, p.id, cache);
    const off = inputOffset(c.offset);
    let t0; let t1;
    if (args.end) { t1 = parseTime(args.end, off); t0 = t1 - (Number(args.hours_before ?? 72)) * 3600000; }
    else if (args.from || args.to) { t0 = args.from ? parseTime(args.from, off) : -Infinity; t1 = args.to ? parseTime(args.to, off) : Infinity; }
    else throw new ToolError(400, 'give end (+hours_before) or from/to');
    const inS = args.include_start !== false; const inE = args.include_end !== false;
    const inWin = (ms) => ms !== null && (inS ? ms >= t0 : ms > t0) && (inE ? ms <= t1 : ms < t1);
    const all = c.of('MedicationAdministration').map((a) => adminRow(a, c));
    const given = all.filter((r) => !r.status || ['completed', 'in-progress'].includes(r.status));
    const win = given.filter((r) => inWin(r._ms)).sort((a, b) => a._ms - b._ms);
    const notes = [];
    if (all.length - given.length) notes.push(`${all.length - given.length} administrations with status not-done/stopped/entered-in-error ignored.`);
    const useCodes = args.use_code_prefixes !== false;
    const matchedIds = new Set();
    const drugs = args.drugs.map(parseDrug).map((d) => {
      const dn0 = [];
      const m = drugMatcher(d.key, d.match, useCodes); const hit = m.hit; const frags = m.frags;
      if (!m.inTable) dn0.push(`"${d.label}" is not in the synonym table: matched by its own name only (pass {name, match:[...]} to add brand names or formulary-code prefixes).`);
      const rows = win.map((r) => ({ r, how: hit(r), route: routeOk(r, d.route) })).filter((x) => x.how && x.route !== 'no' && !(x.route === 'unknown' && args.route_unknown === 'exclude'));
      rows.forEach((x) => matchedIds.add(x.r.id));
      const first = rows[0] || null;
      const dn = [...dn0];
      if (first) {
        const near = rows.filter((x) => x !== first && Math.abs(x.r._ms - first.r._ms) <= 30 * 60000 && x.r.source !== first.r.source);
        if (near.length) dn.push(`Same drug also recorded by ${near[0].r.source} at ${near[0].r.time} (within 30 min of the first): likely the same dose documented twice; first_in_window uses the earliest record.`);
        if (first.route === 'unknown') dn.push(`First record has no route; route filter "${d.route}" could not be confirmed for it.`);
        if (Math.abs(first.r._ms - t0) <= 15 * 60000) dn.push(`First administration is within 15 min of the window start (${shown(new Date(t0).toISOString())}): check boundary inclusion.`);
      }
      const excludedByRoute = win.filter((r) => hit(r) && routeOk(r, d.route) === 'no').length;
      if (excludedByRoute) dn.push(`${excludedByRoute} record(s) of this drug excluded by route filter "${d.route}".`);
      const before = given.filter((r) => r._ms < t0 && hit(r)).length;
      return { drug: d.label, administered_in_window: !!first, first_in_window: first ? first.r.time : null, count_in_window: rows.length,
        first_record: first ? { ...strip([first.r])[0], matched_by: first.how } : null,
        record_names_matched: [...new Set(rows.map((x) => x.r.name_in_record || x.r.name))], match_fragments: frags, route_filter: d.route, administrations_before_window: before, notes: dn };
    });
    const present = drugs.filter((d) => d.first_record).sort((a, b) => String(a.first_record.time).localeCompare(String(b.first_record.time)));
    const unmapped = [...new Set(win.filter((r) => !matchedIds.has(r.id) && CODEISH.test(r.name_in_record || '') && !r.name_from_order).map((r) => r.name_in_record))];
    if (unmapped.length) notes.push(`Coded records in the window with no drug name and not matched to any requested drug (check none is one of yours): ${unmapped.join(', ')}.`);
    return { patient: { id: p.id, mrn: args.patient }, window: { from: shown(new Date(t0).toISOString()), to: shown(new Date(t1).toISOString()), start_inclusive: inS, end_inclusive: inE },
      administrations_in_window: win.length, drugs, administered: present.map((d) => ({ name: d.drug, first_in_window: d.first_in_window })), first: present[0]?.drug ?? null,
      tie_for_first: present.length > 1 && present[0].first_record.time === present[1].first_record.time, notes, time_zone: zoneNote() };
  },
}];
