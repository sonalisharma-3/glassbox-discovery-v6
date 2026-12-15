// imaging.film_context — read-only, per imaging study: the exact acquisition time and accession, the report
// state (signed / draft / retracted / none) with what a SIGNED report's text says about a stated set of
// findings, plus time-anchored chart context: matching medication administrations in a stated window before
// the study (summed per unit and route, unknown route kept apart) and the last matching lab results at or
// before the study. Every number carries its record id and time. Nothing is inferred from images; a study
// with no signed report says so instead of guessing.
import { ToolError } from '../lib/client.mjs';
import { resolvePatient, chart, labRow, adminRow, analyteMatch, norm, shown, mrnOf } from '../lib/record.mjs';
import { mentions, reportState, VOCAB } from './imaging_timeline.mjs';
import { routeOf } from './research_prescreen.mjs';

/** Stated defaults, all overridable per call. */
export const DEFAULTS = {
  medications: ['furosemide', 'bumetanide', 'torsemide'],
  labs: ['creatinine', 'NT-proBNP', 'BNP'],
  window_hours: 24,
  findings: ['pulmonary_edema', 'pleural_effusion'],
};

const compact = (s) => norm(s).replace(/ /g, '');
/** Lab query match: word match via analyteMatch, or the same letters ignoring spaces/punctuation ("NTproBNP" ~ "NT-proBNP"). */
export function labMatches(row, q) {
  if (analyteMatch(row, q) >= 2) return true;
  return compact(row.name) === compact(q);
}
/** Medication match on record name, order name or the caller's code list (exact code). */
export function medMatches(row, terms, codes = []) {
  const n = norm(`${row.name} ${row.name_in_record || ''} ${row.name_from_order || ''}`);
  const t = terms.find((x) => n.includes(norm(x)));
  if (t) return t;
  const raw = `${row.name} ${row.name_in_record || ''}`.toUpperCase();
  return codes.find((c) => raw.split(/[\s·]+/).includes(String(c).toUpperCase())) || null;
}

/** Sum administrations per (unit, route); rows with no numeric dose are listed, not summed. */
export function sumDoses(rows) {
  const totals = {};
  for (const r of rows) {
    if (typeof r.dose !== 'number') continue;
    const key = `${r.dose_unit || 'unit not recorded'} | ${r.route_used}`;
    totals[key] = (totals[key] || 0) + r.dose;
  }
  return Object.entries(totals).map(([k, total]) => { const [unit, route] = k.split(' | '); return { total, unit, route }; });
}

export default [{
  name: 'imaging.film_context',
  description: 'Read-only, per imaging study of one patient (oldest first): exact acquisition time and accession, report state (signed / draft / retracted / none) and what a SIGNED report says about stated findings (quoted, mentioned/negated), plus chart context anchored to that study time: matching medication administrations in a stated window before it (summed per unit and route; unknown route kept apart, never assumed IV) and the last matching lab result per test at or before it. Every value carries its record id and time. No image interpretation; studies with no signed report say "not read".',
  annotations: { readOnlyHint: true },
  friction: ['F96', 'F97', 'F98', 'F99'],
  inputSchema: { type: 'object', required: ['patient'], properties: {
    patient: { type: 'string', description: 'MRN or Patient id' },
    modality: { type: 'string', description: 'CT, MR, US, NM, XR (CR/DX). Default: all.' },
    body_part: { type: 'string', description: 'Substring of body part or description, e.g. "chest". Default: all.' },
    accessions: { type: 'array', items: { type: 'string' }, description: 'Only these accessions. Default: all matching studies.' },
    from: { type: 'string', description: 'Only studies on/after this date (YYYY-MM-DD). Default: no limit.' },
    to: { type: 'string', description: 'Only studies on/before this date (YYYY-MM-DD). Default: no limit.' },
    medications: { type: 'array', items: { type: 'string' }, description: `Medication name terms. Default: ${DEFAULTS.medications.join(', ')}.` },
    medication_codes: { type: 'array', items: { type: 'string' }, description: 'Exact pharmacy codes as shown in the record, matched in addition to names. Default: none.' },
    route: { type: 'string', description: 'Only count this route in totals, e.g. "intravenous". Default: all routes, reported separately.' },
    window_hours: { type: 'number', description: `Medication window before each study. Default: ${DEFAULTS.window_hours}.` },
    labs: { type: 'array', items: { type: 'string' }, description: `Lab tests (name or code). Default: ${DEFAULTS.labs.join(', ')}.` },
    findings: { type: 'array', items: { type: 'string' }, description: `Report vocabulary labels to quote. Default: ${DEFAULTS.findings.join(', ')}. Labels: ${Object.keys(VOCAB).join(', ')}.` },
  } },
  example: { patient: 'MRN-0001', modality: 'XR', body_part: 'chest', from: 'YYYY-MM-DD' },
  async run(args, { api, cache }) {
    if (!args.patient) throw new ToolError(400, 'patient (MRN) is required');
    const wh = args.window_hours ?? DEFAULTS.window_hours;
    if (!(wh > 0)) throw new ToolError(400, 'window_hours must be a positive number');
    const medTerms = args.medications || DEFAULTS.medications; const labTerms = args.labs || DEFAULTS.labs;
    const findLabels = args.findings || DEFAULTS.findings;
    if (medTerms.some((x) => !norm(x)) || labTerms.some((x) => !norm(x))) throw new ToolError(400, 'medications and labs terms must be non-empty');
    const bad = findLabels.filter((l) => !VOCAB[l]); if (bad.length) throw new ToolError(400, `Unknown finding labels: ${bad.join(', ')}`);
    const vocab = Object.fromEntries(findLabels.map((l) => [l, VOCAB[l]]));

    const p = await resolvePatient(api, args.patient); const mrn = mrnOf(p) || args.patient;
    const c = await chart(api, p.id, cache);
    const admins = c.of('MedicationAdministration').map((a) => adminRow(a, c)).filter((r) => r._ms != null);
    const labs = c.of('Observation').filter((o) => o.valueQuantity || o.valueString).map((o) => labRow(o, c)).filter((r) => r._ms != null);

    const fam = (m) => (['CR', 'DX', 'XR'].includes(m) ? 'XR' : m);
    const wl = await api.get('/api/pacs/worklist', { queue: 'all', all: '1' });
    let rows = (wl.rows || []).filter((r) => r.patient?.mrn === mrn);
    const total = rows.length;
    if (args.modality) rows = rows.filter((r) => fam(r.modality) === fam(String(args.modality).toUpperCase()));
    if (args.body_part) rows = rows.filter((r) => `${r.bodyPart || ''} ${r.description || ''}`.toLowerCase().includes(String(args.body_part).toLowerCase()));
    if (args.accessions) rows = rows.filter((r) => args.accessions.map(String).includes(String(r.accession)));
    if (args.from) rows = rows.filter((r) => String(shown(r.started) || r.started).slice(0, 10) >= args.from);
    if (args.to) rows = rows.filter((r) => String(shown(r.started) || r.started).slice(0, 10) <= args.to);
    rows.sort((a, b) => String(a.started).localeCompare(String(b.started)));

    const studies = [];
    for (const r of rows) {
      const t = Date.parse(r.started);
      const d = await api.get(`/api/pacs/studies/${r.id}`);
      const rep = d.report || null; const state = reportState(rep);
      const text = [rep?.conclusion, (rep?.extension || []).find((e) => /report-findings/.test(e.url))?.valueString,
        ...(d.addenda || []).filter((a) => reportState(a) === 'signed').map((a) => a.conclusion)].filter(Boolean).join('\n');
      const m = state === 'signed' ? mentions(text, vocab) : {};
      const findings = Object.fromEntries(findLabels.map((l) => [l, state !== 'signed' ? 'not read: no signed report' : m[l] ? { state: m[l].state, quote: m[l].quote } : 'not mentioned in report']));

      const inWin = Number.isNaN(t) ? [] : admins.filter((a) => a._ms <= t && a._ms > t - wh * 3600e3)
        .map((a) => ({ a, term: medMatches(a, medTerms, args.medication_codes || []) })).filter((x) => x.term)
        .map(({ a, term }) => { const ro = routeOf(a); return { id: a.id, name: a.name, name_in_record: a.name_in_record, matched: term, dose: a.dose, dose_unit: a.dose_unit, route_used: ro.route || 'route not recorded', route_basis: ro.basis, status: a.status, source: a.source, time: a.time }; })
        .filter((x) => !/not-done|entered-in-error|stopped/i.test(x.status || ''));
      const counted = args.route ? inWin.filter((x) => norm(x.route_used) === norm(args.route)) : inWin;
      const lastLabs = {};
      for (const q of labTerms) {
        const hits = Number.isNaN(t) ? [] : labs.filter((l) => l._ms <= t && labMatches(l, q)).sort((a, b) => b._ms - a._ms);
        const byName = {};
        for (const h of hits) if (!byName[h.name]) byName[h.name] = { id: h.id, name: h.name, value: h.value, unit: h.unit, specimen: h.specimen, flag: h.flag, time: h.time, hours_before_study: Math.round(((t - h._ms) / 3600e3) * 10) / 10 };
        lastLabs[q] = Object.keys(byName).length ? Object.values(byName) : 'none on record at or before this study';
      }
      studies.push({
        study: `ImagingStudy/${r.id}`, accession: r.accession || null, time: shown(r.started) || r.started || null, modality: r.modality, description: r.description || null,
        report_state: state, report_issued: shown(rep?.issued) || null, findings,
        ...(state !== 'signed' ? { needs_read: state === 'none' ? 'no report: images need a radiologist read' : state === 'retracted' ? 'report retracted (entered-in-error): images need a new read' : `report is ${state}, not signed` } : {}),
        medications_in_window: { window: `${wh} h before study time`, administrations: inWin, totals: sumDoses(counted), ...(args.route ? { totals_route_filter: args.route, excluded_other_or_unknown_route: inWin.length - counted.length } : {}) },
        last_labs_at_or_before: lastLabs,
      });
    }
    return {
      patient: mrn, patient_id: p.id,
      defaults: { modality: args.modality || 'all', body_part: args.body_part || 'all', medications: medTerms, medication_codes: args.medication_codes || [], route: args.route || 'all (reported separately)', window_hours: wh, labs: labTerms, findings: findLabels },
      studies_on_record: total, listed: studies.length, studies,
      caveats: [
        'Report text only; nothing here reads images. "not read" means no signed report, not a normal film. "not mentioned" is not "absent".',
        'Medication window is (study time - window, study time]. Route comes from the record; if empty it is "route not recorded" (ICU input rows are marked as implied IV, stated in route_basis). Not-done/stopped/entered-in-error administrations are excluded.',
        'Last lab is per distinct test name, so e.g. serum and urine creatinine appear separately; check specimen.',
      ],
    };
  },
}];
