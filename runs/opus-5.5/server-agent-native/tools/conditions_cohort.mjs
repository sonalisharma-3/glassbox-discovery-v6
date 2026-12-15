// conditions.find_across_patients — read-only search for diagnosis codes across an MRN list or range.
// Code specs can be pinned to a code system ("ICD-9:V08" vs "ICD-10:V08" mean different things), match
// exactly or by prefix (dots ignored), and are grouped under caller labels. Per patient it returns every
// matching Condition with its code, system, name, status, dates and record id, and a draft
// case-summary TEXT for a person to review. It writes nothing.
import { resolvePatient, chart } from '../lib/record.mjs';
import { conditionRow } from './conditions.mjs';
import { mrnRange } from './research_prescreen.mjs';
import { ToolError } from '../lib/client.mjs';

const bare = (c = '') => String(c).replace(/\./g, '').toUpperCase().trim();

/** Parse "ICD-10:B18.2", "icd9:070.x", "B20" into { system|null, code, prefix }. */
export function parseSpec(s) {
  const m = String(s).trim().match(/^(icd-?9(?:-cm)?|icd-?10(?:-cm)?|snomed)\s*:\s*(.+)$/i);
  const system = m ? (/9/.test(m[1]) ? 'ICD-9' : /10/.test(m[1]) ? 'ICD-10' : 'SNOMED') : null;
  const raw = (m ? m[2] : String(s)).trim();
  const prefix = /\.?x+$/i.test(raw) || !/\./.test(raw);
  return { system, code: bare(raw.replace(/\.?x+$/i, '')), prefix, text: String(s) };
}
export function specHit(row, spec) {
  return row.codes.some((k) => (!spec.system || k.system === spec.system) && (spec.prefix ? bare(k.code).startsWith(spec.code) : bare(k.code) === spec.code));
}

export default [{
  name: 'conditions.find_across_patients',
  description: 'Search diagnoses (Condition codes) across many patients (MRN list or range). Give labelled groups of code specs, e.g. {"label": ["ICD-10:X00.x", "ICD-9:000.0"]}; specs without a dot or ending in "x" are prefixes, dotted ones exact; prefix a system ("ICD-9:" / "ICD-10:") where codes collide across systems. Returns per patient the matching diagnoses with code, system, name, status, dates and record ids, plus a draft case-summary text for a person to review. Read-only: drafts are text only, nothing is filed or sent.',
  annotations: { readOnlyHint: true },
  friction: ['F83', 'F84', 'F86'],
  inputSchema: { type: 'object', required: ['groups'], properties: {
    mrns: { type: 'array', items: { type: 'string' } },
    mrn_range: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } } },
    groups: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } }, description: 'label -> code specs' },
    include_inactive: { type: 'boolean', description: 'Default true: any diagnosis on record counts (historic encounters included).' },
    draft_title: { type: 'string', description: 'Title used in the draft text. Default "Case report (draft)".' },
  } },
  example: { mrn_range: { from: 'MRN-0001', to: 'MRN-0010' }, groups: { 'Condition A': ['ICD-10:X00.x', 'ICD-9:000.0'] } },
  async run(args, { api, cache }) {
    const groups = Object.entries(args.groups || {}).map(([label, specs]) => ({ label, specs: (specs || []).map(parseSpec) }));
    if (!groups.length || groups.some((g) => !g.specs.length)) throw new ToolError(400, 'groups is required: {"label": ["code spec", ...]} (no default code list is assumed)');
    const list = args.mrns?.length ? args.mrns : args.mrn_range ? mrnRange(args.mrn_range.from, args.mrn_range.to) : null;
    if (!list) throw new ToolError(400, 'give mrns or mrn_range');
    const includeInactive = args.include_inactive !== false;
    const title = args.draft_title || 'Case report (draft)';
    const unpinned = groups.flatMap((g) => g.specs.filter((s) => !s.system && /^[V-Z]/.test(s.code)).map((s) => s.text));
    const cases = []; const notFound = []; const errors = []; let screened = 0; const systemsSeen = new Set();
    const one = async (mrn) => {
      let p; try { p = await resolvePatient(api, mrn); } catch (e) { if (e.status === 404) notFound.push(mrn); else errors.push({ mrn, error: e.message }); return; }
      const c = await chart(api, p.id, cache); screened += 1;
      let rows = c.of('Condition').map((r) => conditionRow(r, c));
      rows.forEach((r) => r.codes.forEach((k) => systemsSeen.add(k.system)));
      if (!includeInactive) rows = rows.filter((r) => !r.clinical_status || /active|recurr|relapse/i.test(r.clinical_status));
      const hits = groups.map((g) => {
        const m = rows.filter((r) => g.specs.some((s) => specHit(r, s)));
        return m.length ? { condition: g.label, codes: [...new Set(m.flatMap((r) => r.codes.filter((k) => g.specs.some((s) => (!s.system || k.system === s.system) && (s.prefix ? bare(k.code).startsWith(s.code) : bare(k.code) === s.code))).map((k) => `${k.system} ${k.code}`)))], diagnoses: m.map((r) => ({ id: r.id, name: r.name, codes: r.codes, clinical_status: r.clinical_status, recorded: r.recorded, onset: r.onset, encounter: r.encounter, encounter_start: r.encounter_start })) } : null;
      }).filter(Boolean);
      if (!hits.length) return;
      const lines = hits.map((h) => `- ${h.condition}: ${h.codes.join(', ')} (${h.diagnoses.length} diagnosis record(s); first recorded ${h.diagnoses.map((d) => d.recorded || d.encounter_start).filter(Boolean).sort()[0] || 'date not recorded'})`);
      cases.push({ mrn, patient: `Patient/${p.id}`, conditions: hits.map((h) => h.condition), codes: hits.flatMap((h) => h.codes), matches: hits,
        draft_text: `${title}\nPatient MRN: ${mrn}\nReportable condition(s) documented in the record:\n${lines.join('\n')}\nSource: coded diagnoses in the hospital record (record ids listed in the matches). Clinical status, laboratory confirmation and case definition NOT assessed by this draft; a person must review before filing.` });
    };
    for (let i = 0; i < list.length; i += 8) await Promise.all(list.slice(i, i + 8).map(one));
    const order = new Map(list.map((m, i) => [m, i])); cases.sort((a, b) => order.get(a.mrn) - order.get(b.mrn));
    return {
      defaults: { include_inactive: includeInactive, draft_title: title },
      screened, not_found: notFound, errors, code_systems_on_record: [...systemsSeen],
      cases, case_count: cases.length,
      specs_used: Object.fromEntries(groups.map((g) => [g.label, g.specs.map((s) => `${s.system || 'any system'} ${s.code}${s.prefix ? '*' : ''}`)])),
      caveats: [
        'Coded diagnoses only: a condition described only in notes or results is not found here; absence is not proof of absence.',
        'A diagnosis code is not a confirmed case: case definitions (labs, chronic vs acute) are for a person to apply.',
        ...(unpinned.length ? [`Specs ${unpinned.join(', ')} have no system; letters V-Z mean different things in ICD-9 and ICD-10. Pin them ("ICD-9:..." / "ICD-10:...").`] : []),
        'Draft texts are not filed; creating the chart document is a separate, confirmed action by a person.',
      ],
    };
  },
}];
