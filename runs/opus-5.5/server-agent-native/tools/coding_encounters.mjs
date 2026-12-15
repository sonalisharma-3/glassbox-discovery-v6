// coding.diagnoses_by_encounter — read-only: the diagnosis codes recorded on a patient's encounters in a
// period, grouped by encounter, with code system, plus an optional roll-up to a payment-model category
// (e.g. CMS-HCC) using the platform's terminology map ($translate) or a mapping table the caller supplies.
// It never guesses a mapping: codes without one are listed as unmapped, with the reason.
import { resolvePatient, chart, shown, timeInfo, refId, parseTime } from '../lib/record.mjs';
import { conditionRow } from './conditions.mjs';
import { ToolError } from '../lib/client.mjs';

const bare = (c = '') => String(c).replace(/\./g, '').toUpperCase().trim();
export const dotted = (system, c) => { const b = bare(c); return system === 'ICD-10' && b.length > 3 ? `${b.slice(0, 3)}.${b.slice(3)}` : system === 'ICD-9' && /^\d/.test(b) && b.length > 3 ? `${b.slice(0, 3)}.${b.slice(3)}` : system === 'ICD-9' && /^V/.test(b) && b.length > 3 ? `${b.slice(0, 3)}.${b.slice(3)}` : system === 'ICD-9' && /^E/.test(b) && b.length > 4 ? `${b.slice(0, 4)}.${b.slice(4)}` : b; };

/** Roll codes up to categories. mapFn(code) -> [{category, model?}] | null (null = no mapping available). */
export function rollUp(codes, mapFn) {
  const by = new Map(); const unmapped = []; const noMap = [];
  for (const k of codes) {
    const hits = mapFn(k);
    if (hits === null) { noMap.push(k); continue; }
    if (!hits.length) { unmapped.push(k); continue; }
    for (const h of hits) { const key = `${h.model || ''}|${h.category}`; if (!by.has(key)) by.set(key, { category: h.category, model: h.model || null, codes: [] }); const e = by.get(key); if (!e.codes.includes(k.dotted)) e.codes.push(k.dotted); }
  }
  return { categories: [...by.values()].sort((a, b) => String(a.category).localeCompare(String(b.category), undefined, { numeric: true })), unmapped, no_mapping: noMap };
}

export default [{
  name: 'coding.diagnoses_by_encounter',
  description: 'Diagnosis codes recorded on a patient\'s encounters whose start falls in a period (default: calendar year given as `year`), grouped by encounter with class, dates and code system (ICD-9 vs ICD-10 kept apart), plus diagnoses in the period with no encounter link. Optional roll-up to categories (e.g. CMS-HCC) via the platform terminology map or a caller-supplied table {code: [category]}; codes without a mapping are listed, never guessed. Read-only.',
  annotations: { readOnlyHint: true },
  friction: ['F87', 'F88', 'F89'],
  inputSchema: { type: 'object', required: ['patient'], properties: {
    patient: { type: 'string' },
    year: { type: 'integer', description: 'Calendar year of encounter start (record wall clock). Or give from/to.' },
    from: { type: 'string', description: 'YYYY-MM-DD (inclusive), record wall clock' }, to: { type: 'string', description: 'YYYY-MM-DD (inclusive)' },
    encounter_classes: { type: 'array', items: { type: 'string' }, description: 'e.g. ["EMER","IMP","AMB"]. Default: all.' },
    map: { type: 'string', enum: ['none', 'platform'], description: 'Default "platform" = ConceptMap/$translate ICD-10-CM -> CMS-HCC if a mapping file is loaded.' },
    model: { type: 'string', description: 'Keep only this model from the platform map (e.g. "V28"). Default: all models returned.' },
    mapping_table: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } }, description: 'Caller table {"ICD10CODE": ["CATEGORY"]}, dots ignored. Overrides the platform map.' },
  } },
  example: { patient: 'MRN-0001', year: 2100, map: 'platform', model: 'MODEL' },
  async run(args, { api, cache }) {
    if (!args.year && !args.from) throw new ToolError(400, 'give year, or from (and optionally to)');
    const p = await resolvePatient(api, args.patient);
    const c = await chart(api, p.id, cache);
    const off = c.offset || '+00:00';
    const from = args.year ? parseTime(`${args.year}-01-01 00:00`, off) : parseTime(`${args.from} 00:00`, off);
    const to = args.year ? parseTime(`${args.year}-12-31 23:59`, off) + 59999 : args.to ? parseTime(`${args.to} 23:59`, off) + 59999 : Infinity;
    const classes = (args.encounter_classes || []).map((x) => x.toUpperCase());
    const encs = c.of('Encounter').map((e) => ({ e, t: timeInfo(e.period?.start), cls: (e.class?.code ?? e.class?.[0]?.code ?? '').toUpperCase() }))
      .filter((x) => x.t?.ms != null && x.t.ms >= from && x.t.ms <= to && (!classes.length || classes.includes(x.cls)));
    const inSet = new Set(encs.map((x) => x.e.id));
    const rows = c.of('Condition').map((r) => ({ r, row: conditionRow(r, c) }));
    const byEnc = encs.sort((a, b) => a.t.ms - b.t.ms).map((x) => ({
      encounter: `Encounter/${x.e.id}`, class: x.cls, start: shown(x.e.period?.start), start_record_local: x.t.local, end: shown(x.e.period?.end),
      diagnoses: rows.filter(({ r }) => refId(r.encounter) === x.e.id).map(({ row }) => ({ id: row.id, name: row.name, codes: row.codes.map((k) => ({ system: k.system, code: k.code, dotted: dotted(k.system, k.code) })), category: row.category })),
    }));
    const unlinked = rows.filter(({ r }) => !r.encounter && (() => { const t = timeInfo(r.recordedDate || r.onsetDateTime); return t?.ms != null && t.ms >= from && t.ms <= to; })()).map(({ row }) => ({ id: row.id, name: row.name, codes: row.codes, recorded: row.recorded }));
    const codeMap = new Map();
    for (const e of byEnc) for (const d of e.diagnoses) for (const k of d.codes) { const key = `${k.system}|${bare(k.code)}`; if (!codeMap.has(key)) codeMap.set(key, { system: k.system, code: bare(k.code), dotted: k.dotted, name: d.name, encounters: [] }); const m = codeMap.get(key); if (!m.encounters.includes(e.encounter)) m.encounters.push(e.encounter); }
    const codes = [...codeMap.values()].sort((a, b) => a.system.localeCompare(b.system) || a.code.localeCompare(b.code));
    const mode = args.mapping_table ? 'caller table' : (args.map || 'platform');
    let rolled = null; const notes = [];
    if (mode === 'caller table') {
      const t = Object.fromEntries(Object.entries(args.mapping_table).map(([k, v]) => [bare(k), v]));
      rolled = rollUp(codes, (k) => (k.system !== 'ICD-10' ? null : (t[k.code] || []).map((category) => ({ category }))));
    } else if (mode === 'platform') {
      const cacheMap = new Map(); let anyLoaded = false;
      for (const k of codes.filter((x) => x.system === 'ICD-10')) {
        const res = await api.get('/fhir/R4/ConceptMap/$translate', { system: 'http://hl7.org/fhir/sid/icd-10-cm', code: k.code, targetsystem: 'cmshcc' });
        const params = res.parameter || [];
        const msg = params.find((x) => x.name === 'message')?.valueString || '';
        const matches = params.filter((x) => x.name === 'match').map((m) => { const concept = m.part?.find((q) => q.name === 'concept')?.valueCoding || {}; return { category: concept.code, model: (concept.system || '').split('cmshcc-')[1] || null }; }).filter((h) => !args.model || h.model === args.model);
        if (params.find((x) => x.name === 'result')?.valueBoolean) anyLoaded = true;
        cacheMap.set(k.code, /no mapping loaded/i.test(msg) ? 'none' : matches);
      }
      rolled = rollUp(codes, (k) => (k.system !== 'ICD-10' || cacheMap.get(k.code) === 'none' ? null : cacheMap.get(k.code) || []));
      if (!anyLoaded && cacheMap.size) notes.push('The platform answered "No mapping loaded" for every ICD-10 code: no CMS-HCC mapping file is loaded on this platform. Categories cannot be derived here; pass mapping_table with the model\'s published ICD-10 mapping, or ask an administrator to load it. These codes are listed under no_mapping, which means "unknown", not "no HCC".');
    }
    const icd9 = codes.filter((k) => k.system === 'ICD-9');
    if (icd9.length && rolled) notes.push(`${icd9.length} ICD-9 code(s) are listed under no_mapping: ICD-10-based models do not take ICD-9 codes, and no crosswalk was applied.`);
    return {
      patient: { id: p.id, mrn: args.patient },
      defaults: { period: args.year ? `${args.year}-01-01..${args.year}-12-31 (record wall clock ${off})` : `${args.from}..${args.to || 'open'}`, encounter_classes: classes.length ? classes : 'all', map: mode, model: args.model || 'all returned' },
      encounters: byEnc, encounter_count: byEnc.length, diagnoses_without_encounter_in_period: unlinked,
      distinct_codes: codes,
      ...(rolled ? { categories: rolled.categories, unmapped: rolled.unmapped.map((k) => k.dotted), no_mapping: rolled.no_mapping.map((k) => `${k.system} ${k.dotted}`) } : {}),
      notes,
      caveats: ['Codes are as recorded on the encounter; no hierarchy, validity-year or payment-model rule is applied unless the mapping does so.', 'A category list is decision support for a coder; it is not a submission.'],
    };
  },
}];
