import { resolvePatient, chart, display, codes, refId, shown, norm } from '../lib/record.mjs';

const SYS = (s = '') => (/icd-?10|icd10/i.test(s) ? 'ICD-10' : /icd-?9|icd9/i.test(s) ? 'ICD-9' : /snomed/i.test(s) ? 'SNOMED' : s || 'unknown');
const bare = (c) => String(c || '').replace(/\./g, '').toUpperCase();

export function conditionRow(r, c) {
  const cs = codes(r.code);
  const enc = c.index.get(`Encounter/${refId(r.encounter)}`);
  return {
    id: `Condition/${r.id}`,
    name: display(r.code) || 'unnamed',
    codes: cs.map((x) => ({ system: SYS(x.system), code: x.code, display: x.display || null })),
    category: (r.category || []).map((k) => display(k)).filter(Boolean),
    clinical_status: display(r.clinicalStatus) || null,
    verification: display(r.verificationStatus) || null,
    onset: shown(r.onsetDateTime) || null,
    recorded: shown(r.recordedDate) || null,
    encounter: r.encounter?.reference ?? null,
    encounter_class: enc?.class?.code ?? enc?.class?.[0]?.code ?? null,
    encounter_start: shown(enc?.period?.start) || null,
  };
}
/** Does a condition row match a code spec like "R18", "R18.x", "K70.31", "789.59" (prefix match ignoring dots)? */
export const codeMatches = (row, spec) => {
  const s = bare(String(spec).replace(/\.?x+$/i, ''));
  const exact = !/x$/i.test(String(spec)) && /\./.test(String(spec));
  return row.codes.some((k) => (exact ? bare(k.code) === s : bare(k.code).startsWith(s)));
};

export default [{
  name: 'conditions.find',
  description: 'List diagnoses / problems (Condition resources) for one patient WITH their codes (ICD-9, ICD-10, SNOMED) and code system, category (problem list vs encounter diagnosis), status, dates and encounter. Filter by code (prefix, dots ignored; "R18.x" = R18*, "K70.31" exact) and/or text. Answers "is code X on record?" with the matching rows and an explicit "not found among N conditions" when absent.',
  annotations: { readOnlyHint: true },
  friction: ['F15'],
  inputSchema: { type: 'object', required: ['patient'], properties: {
    patient: { type: 'string' },
    codes: { type: 'array', items: { type: 'string' }, description: 'Code specs, any match. Prefix by default; with a dot and no trailing x = exact.' },
    text: { type: 'string', description: 'Words that must all appear in the name' },
    include_inactive: { type: 'boolean', description: 'Default true (any diagnosis on record counts); false = active only' },
  } },
  example: { patient: 'MRN-0001', codes: ['CODE.x', 'CODE.1'] },
  async run(args, { api, cache }) {
    const p = await resolvePatient(api, args.patient);
    const c = await chart(api, p.id, cache);
    let rows = c.of('Condition').map((r) => conditionRow(r, c));
    const total = rows.length; const notes = [];
    if (args.include_inactive === false) rows = rows.filter((r) => !r.clinical_status || /active|recurr|relapse/i.test(r.clinical_status));
    if (args.text) { const ws = norm(args.text).split(' '); rows = rows.filter((r) => ws.every((w) => norm(r.name).includes(w))); }
    let per = null;
    if (args.codes?.length) {
      rows = rows.filter((r) => args.codes.some((s) => codeMatches(r, s)));
      per = Object.fromEntries(args.codes.map((s) => [s, rows.filter((r) => codeMatches(r, s)).map((r) => r.id)]));
    }
    const uncoded = c.of('Condition').filter((r) => !codes(r.code).length).length;
    if (uncoded) notes.push(`${uncoded} of ${total} conditions carry no code (name only); they cannot match a code filter.`);
    if (!rows.length) notes.push(`No matching condition among ${total} on record${args.codes ? ` for codes ${args.codes.join(', ')}` : ''}. Absence in the record is not proof the condition is absent clinically.`);
    const systems = [...new Set(c.of('Condition').flatMap((r) => codes(r.code).map((k) => SYS(k.system))))];
    return { patient: { id: p.id, mrn: args.patient }, total_conditions: total, code_systems_on_record: systems, matched: rows.length, by_code: per, rows, notes };
  },
}];
