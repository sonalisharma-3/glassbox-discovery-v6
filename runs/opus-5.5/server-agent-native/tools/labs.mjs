import { resolvePatient, chart, labRow, analyteMatch, adminRow, parseTime, norm, strip, hasCategory, inputOffset, zoneNote } from '../lib/record.mjs';
import { ToolError } from '../lib/client.mjs';
import { drugMatcher } from './meds_exposure.mjs';

const SPECIMEN_ALIASES = { blood: ['blood', 'serum', 'plasma'], urine: ['urine'], pleural: ['pleural'], ascites: ['ascites', 'peritoneal'], csf: ['cerebrospinal', 'csf'], fluid: ['fluid', 'pleural', 'ascites', 'joint', 'peritoneal'] };
const specimenOk = (row, want) => {
  if (!want || want === 'any') return true;
  const s = norm(row.specimen);
  return (SPECIMEN_ALIASES[want] || [norm(want)]).some((a) => s.includes(a));
};

export default [{
  name: 'labs.find_values',
  description: 'Find laboratory results for one patient by analyte name or code, with value, unit, reference range, computed low/normal/high flag, specimen type (blood/urine/fluid), collection time (record wall clock + UTC) and the source Observation id. Modes: exact time ("at"), window ("from"/"to"), or "first result after" an anchor time or an anchor medication administration (by name). Returns ALL matching rows, not 50 at a time, and lists ambiguities (several codes or specimens sharing one name).',
  annotations: { readOnlyHint: true },
  friction: ['F1', 'F2', 'F5', 'F7'],
  inputSchema: {
    type: 'object', required: ['patient', 'analyte'],
    properties: {
      patient: { type: 'string', description: 'MRN or Patient id' },
      analyte: { description: 'Name (e.g. "Hemoglobin", "Calcium, Total") or local code; string or array of alternatives', anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
      specimen: { type: 'string', description: 'blood (default when the analyte exists in blood) | urine | pleural | ascites | csf | fluid | any' },
      at: { type: 'string', description: 'Exact collection time "YYYY-MM-DD HH:MM" (record wall clock). Returns results at that minute.' },
      from: { type: 'string' }, to: { type: 'string' },
      after: { type: 'string', description: 'Return the first result strictly after this time (plus the next few as context)' },
      anchor_medication: { type: 'string', description: 'Name fragment of a medication administration; "after" defaults to its time. Use with anchor_time to pick one administration.' },
      anchor_time: { type: 'string', description: 'Time of the anchor administration "YYYY-MM-DD HH:MM" (verified against the record)' },
      inclusive: { type: 'boolean', description: 'Count a result at exactly the anchor minute as "after" (default false)' },
      limit: { type: 'integer', description: 'Max rows (default 200)' },
    },
  },
  example: { patient: 'MRN-0001', analyte: 'Potassium', anchor_medication: 'Furosemide', anchor_time: 'YYYY-MM-DD HH:MM' },
  async run(args, { api, cache }) {
    const p = await resolvePatient(api, args.patient);
    const c = await chart(api, p.id, cache);
    const notes = [];
    const queries = Array.isArray(args.analyte) ? args.analyte : [args.analyte];
    if (!queries.filter(Boolean).length) throw new ToolError(400, 'analyte is required');
    const labs = c.of('Observation').filter((o) => hasCategory(o, 'laboratory') && o.status !== 'cancelled' && o.status !== 'entered-in-error').map((o) => labRow(o, c));
    // best match level per query
    let matched = [];
    for (const q of queries) {
      const scored = labs.map((r) => [analyteMatch(r, q), r]).filter(([s]) => s > 0);
      const best = Math.max(0, ...scored.map(([s]) => s));
      matched.push(...scored.filter(([s]) => s === best).map(([, r]) => r));
      if (!scored.length) notes.push(`No lab named or coded like "${q}" in this chart (${labs.length} lab results searched).`);
      else if (best < 3) notes.push(`"${q}" had no exact name match; using partial matches: ${[...new Set(scored.filter(([s]) => s === best).map(([, r]) => r.name))].join('; ')}`);
    }
    matched = [...new Map(matched.map((r) => [r.id, r])).values()];
    // specimen default: blood if any blood rows exist
    const specimens = [...new Set(matched.map((r) => r.specimen))];
    let spec = args.specimen;
    if (!spec) {
      if (specimens.length > 1 && matched.some((r) => specimenOk(r, 'blood'))) { spec = 'blood'; notes.push(`Several specimen types share this name (${specimens.join(', ')}). Defaulted to blood; pass specimen:"any" or e.g. "urine" to change.`); }
      else spec = 'any';
    }
    const names = [...new Set(matched.map((r) => `${r.name} [code ${r.code}]`))];
    if (names.length > 1) notes.push(`Several distinct tests matched: ${names.join('; ')}.`);
    let rows = matched.filter((r) => specimenOk(r, spec)).sort((a, b) => (a._ms ?? 0) - (b._ms ?? 0));
    const excluded = matched.length - rows.length;
    if (excluded) notes.push(`${excluded} result(s) of other specimen types excluded by specimen="${spec}".`);

    const off = inputOffset(c.offset);
    let anchor = null;
    if (args.anchor_medication) {
      const want = norm(args.anchor_medication);
      const dm = drugMatcher(args.anchor_medication);
      const admins = c.of('MedicationAdministration').map((a) => adminRow(a, c)).filter((a) => norm(`${a.name} ${a.name_in_record || ''}`).includes(want) || dm.hit(a));
      if (!admins.length) notes.push(`No administration matching "${args.anchor_medication}" found in the record.`);
      const at = args.anchor_time ? parseTime(args.anchor_time, off) : null;
      let pick = null;
      if (at !== null) { pick = admins.find((a) => a._ms === at) || null; if (!pick) { pick = admins.slice().sort((a, b) => Math.abs(a._ms - at) - Math.abs(b._ms - at))[0] || null; if (pick) notes.push(`No "${args.anchor_medication}" administration exactly at ${args.anchor_time}; nearest is ${pick.time}. Using the stated anchor_time, not the nearest.`); } }
      else if (admins.length) { pick = admins.sort((a, b) => a._ms - b._ms)[0]; notes.push(`anchor_time not given: using the FIRST "${args.anchor_medication}" administration (${pick.time}) of ${admins.length}.`); }
      anchor = { medication_query: args.anchor_medication, matched_administrations: admins.length, chosen: pick ? strip([pick])[0] : null, time_used: at !== null ? args.anchor_time : pick?.time ?? null };
      if (!args.after) args = { ...args, after: anchor.time_used };
    }
    let mode = 'all';
    if (args.at) {
      mode = 'at';
      const t = parseTime(args.at, off);
      const minute = (ms) => Math.floor(ms / 60000);
      const exact = rows.filter((r) => r._ms !== null && minute(r._ms) === minute(t));
      if (!exact.length) {
        const near = rows.slice().sort((a, b) => Math.abs(a._ms - t) - Math.abs(b._ms - t)).slice(0, 3);
        notes.push(`No result at exactly ${args.at}. Nearest: ${near.map((r) => `${r.time} ${r.value} ${r.unit || ''}`).join('; ') || 'none'}.`);
        rows = []; return { patient: { id: p.id, mrn: args.patient }, mode, rows: [], nearest: strip(near), notes, record_offset: c.offset, time_zone: zoneNote() };
      }
      rows = exact;
    } else if (args.after) {
      mode = 'first-after';
      const t = parseTime(args.after, off);
      const later = rows.filter((r) => r._ms !== null && (args.inclusive ? r._ms >= t : r._ms > t));
      const before = rows.filter((r) => r._ms !== null && r._ms <= t).slice(-1);
      if (!later.length) notes.push(`No ${spec} result after ${args.after}.`);
      const first = later[0] || null;
      if (first) {
        const gapH = Math.round(((first._ms - t) / 3600000) * 10) / 10;
        notes.push(`First result after the anchor is ${gapH} h later.${gapH > 72 ? ' That is more than 72 h after the anchor: check it is clinically related.' : ''}`);
        const same = later.filter((r) => r._ms === first._ms);
        if (same.length > 1) notes.push(`${same.length} results share that time (different codes/specimens); all are listed.`);
      }
      return { patient: { id: p.id, mrn: args.patient }, mode, anchor, first: first ? strip(later.filter((r) => r._ms === first._ms)) : [], next: strip(later.filter((r) => first && r._ms !== first._ms).slice(0, 3)), last_before: strip(before), notes, specimen_filter: spec, record_offset: c.offset, time_zone: zoneNote() };
    } else {
      if (args.from) { const f = parseTime(args.from, off); rows = rows.filter((r) => r._ms >= f); mode = 'window'; }
      if (args.to) { const t = parseTime(args.to, off); rows = rows.filter((r) => r._ms <= t); mode = 'window'; }
    }
    const limit = Math.max(1, Math.min(Number(args.limit) || 200, 5000));
    if (rows.length > limit) notes.push(`${rows.length} rows; returning the last ${limit} (raise limit or narrow from/to).`);
    return { patient: { id: p.id, mrn: args.patient }, mode, anchor, count: rows.length, rows: strip(rows.slice(-limit)), notes, specimen_filter: spec, record_offset: c.offset, time_zone: zoneNote(),
      };
  },
}, {
  name: 'meds.find_administrations',
  description: 'List medication administrations (MAR and ICU input records) for one patient, filtered by name fragment(s), route and time window. Each row has the drug name (from the order when the administration only carries a formulary code), dose, route, time and the source ids.',
  annotations: { readOnlyHint: true },
  friction: ['F7'],
  inputSchema: { type: 'object', required: ['patient'], properties: {
    patient: { type: 'string' }, names: { type: 'array', items: { type: 'string' }, description: 'Name fragments, any match (case-insensitive)' },
    route: { type: 'string', description: 'e.g. IV; matches route text or code' }, from: { type: 'string' }, to: { type: 'string' },
    include_not_given: { type: 'boolean', description: 'Include statuses other than completed/in-progress (default false)' },
  } },
  example: { patient: 'MRN-0001', names: ['vancomycin'], route: 'IV', from: 'YYYY-MM-DD HH:MM', to: 'YYYY-MM-DD HH:MM' },
  async run(args, { api, cache }) {
    const p = await resolvePatient(api, args.patient);
    const c = await chart(api, p.id, cache);
    const notes = [];
    let rows = c.of('MedicationAdministration').map((a) => adminRow(a, c));
    const total = rows.length;
    if (!args.include_not_given) { const before = rows.length; rows = rows.filter((r) => !r.status || ['completed', 'in-progress'].includes(r.status)); if (before !== rows.length) notes.push(`${before - rows.length} administrations with status not-done/stopped/entered-in-error excluded.`); }
    if (args.names?.length) { const ws = args.names.map(norm); rows = rows.filter((r) => ws.some((w) => norm(`${r.name} ${r.name_in_record || ''}`).includes(w))); }
    if (args.route) { const rt = norm(args.route); const before = rows.length; rows = rows.filter((r) => norm(r.route).includes(rt) || (rt === 'iv' && /intravenous|iv /.test(`${norm(r.route)} `))); const noRoute = c.of('MedicationAdministration').length && rows.length === 0 && before ? ' (route may be missing on ICU input records; retry without route and check method/name)' : ''; notes.push(`route filter "${args.route}" kept ${rows.length} of ${before}${noRoute}.`); }
    if (args.from) { const f = parseTime(args.from, inputOffset(c.offset)); rows = rows.filter((r) => r._ms >= f); }
    if (args.to) { const t = parseTime(args.to, inputOffset(c.offset)); rows = rows.filter((r) => r._ms <= t); }
    rows.sort((a, b) => a._ms - b._ms);
    const byName = {}; for (const r of rows) { byName[r.name] = byName[r.name] || { first: r.time, last: r.time, count: 0 }; byName[r.name].count++; byName[r.name].last = r.time; }
    if (!rows.length) notes.push(`No matching administrations among ${total} on record (searched MAR and ICU input records; orders alone are not administrations).`);
    return { patient: { id: p.id, mrn: args.patient }, count: rows.length, summary_by_name: byName, rows: strip(rows), notes, record_offset: c.offset, time_zone: zoneNote() };
  },
}];
