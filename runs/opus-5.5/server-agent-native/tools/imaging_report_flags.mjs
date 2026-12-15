// imaging.report_flags — read-only: every imaging report for a list of patients, keyed by accession, with
// what the REPORT ITSELF says that matters for triage: the critical-result flag, action/communication
// phrases, "normal" phrases and vocabulary mentions, each quoted. A stated, overridable text rule proposes a
// triage bucket; the proposal is labelled as such and the quotes are there for a person to confirm.
// Nothing reads images; nothing is signed, flagged or sent.
import { ToolError } from '../lib/client.mjs';
import { shown } from '../lib/record.mjs';
import { mentions, reportState, VOCAB } from './imaging_timeline.mjs';

export const RULES = {
  action: ['critical', 'urgent', 'emergent', 'immediate', 'communicated', 'notified', 'discussed with', 'called to', 'paged', 'recommend', 'follow-up', 'follow up', 'further evaluation', 'correlate clinically', 'malposition', 'should be repositioned', 'advance', 'withdraw'],
  normal: ['no acute', 'normal chest', 'within normal limits', 'no active disease', 'unremarkable', 'no acute cardiopulmonary', 'clear lungs', 'lungs are clear'],
};
const NEG_ACTION = /\b(no|without)\s+(critical|urgent|emergent|follow-?up)\b/i;
const sentences = (t) => String(t || '').replace(/\s+/g, ' ').split(/(?<=[.;])\s+|\s(?=\d\.\s)/).map((s) => s.trim()).filter(Boolean);
export function phraseHits(text, phrases) {
  const out = [];
  for (const s of sentences(text)) { const low = s.toLowerCase(); const p = phrases.find((x) => low.includes(x)); if (p && !NEG_ACTION.test(low)) out.push({ phrase: p, quote: s }); }
  return out;
}
/** Proposed bucket from report text and flag (rule stated in output). */
export function propose({ critical, actionHits, normalHits, findings }) {
  if (critical) return { bucket: 'needs-action', basis: 'critical-result flag set on the report' };
  if (actionHits.length) return { bucket: 'needs-action', basis: `report text: "${actionHits[0].phrase}"` };
  if (normalHits.length && !findings.length) return { bucket: 'normal', basis: `report text: "${normalHits[0].phrase}" and no vocabulary finding mentioned` };
  if (findings.length) return { bucket: 'abnormal', basis: `findings mentioned: ${findings.join(', ')}` };
  return { bucket: 'unclear', basis: 'no flag, no action/normal phrase and no vocabulary finding in the text' };
}

const DEVICES = ['endotracheal_tube', 'tracheostomy', 'central_venous_catheter', 'picc', 'port', 'swan_ganz', 'chest_tube', 'enteric_tube', 'pacemaker_or_icd', 'sternotomy_wires', 'surgical_clips'];

export default [{
  name: 'imaging.report_flags',
  description: 'Read-only triage aid over imaging REPORTS for many patients: one row per study with accession, date, report state (signed / draft / retracted / none), the report\'s critical-result flag, quoted action/communication phrases, quoted "normal" phrases and finding mentions, and a PROPOSED bucket (needs-action / abnormal / normal / unclear) from a stated text rule. Filters by modality and body part. No image reading; nothing is changed or sent.',
  annotations: { readOnlyHint: true },
  friction: ['F94', 'F95', 'F93'],
  inputSchema: { type: 'object', required: ['patients'], properties: {
    patients: { type: 'array', items: { type: 'string' }, description: 'MRNs' },
    modality: { type: 'string', description: 'Default: all. "XR" covers CR/DX.' },
    body_part: { type: 'string', description: 'Substring of body part/description. Default: all.' },
    rules: { type: 'object', properties: { action: { type: 'array', items: { type: 'string' } }, normal: { type: 'array', items: { type: 'string' } } }, description: 'Override the phrase lists (lower case).' },
  } },
  example: { patients: ['MRN-0001', 'MRN-0002'], modality: 'XR', body_part: 'chest' },
  async run(args, { api }) {
    if (!Array.isArray(args.patients) || !args.patients.length) throw new ToolError(400, 'patients: give at least one MRN');
    const rules = { action: args.rules?.action || RULES.action, normal: args.rules?.normal || RULES.normal };
    const fam = (m) => (['CR', 'DX', 'XR'].includes(m) ? 'XR' : m);
    const wl = await api.get('/api/pacs/worklist', { queue: 'all', all: '1' });
    const out = []; const notFound = [];
    for (const mrn of args.patients) {
      let rows = (wl.rows || []).filter((r) => r.patient?.mrn === mrn);
      if (!rows.length) { notFound.push(mrn); continue; }
      if (args.modality) rows = rows.filter((r) => fam(r.modality) === fam(String(args.modality).toUpperCase()));
      if (args.body_part) rows = rows.filter((r) => `${r.bodyPart || ''} ${r.description || ''}`.toLowerCase().includes(String(args.body_part).toLowerCase()));
      rows.sort((a, b) => String(a.started).localeCompare(String(b.started)));
      for (const r of rows) {
        const d = await api.get(`/api/pacs/studies/${r.id}`);
        const rep = d.report || null; const state = reportState(rep);
        const addenda = (d.addenda || []).filter((a) => reportState(a) === 'signed');
        const text = [rep?.conclusion, (rep?.extension || []).find((e) => /report-findings/.test(e.url))?.valueString, ...addenda.map((a) => a.conclusion)].filter(Boolean).join('\n');
        const critical = (rep?.extension || []).find((e) => /report-critical/.test(e.url))?.valueBoolean === true;
        const row = { mrn, accession: r.accession || null, study: `ImagingStudy/${r.id}`, date: shown(r.started) || null, modality: r.modality, description: r.description || null, report_state: state, report_id: rep ? `DiagnosticReport/${rep.id}` : null };
        if (state !== 'signed') { row.proposed = { bucket: 'not triageable', basis: state === 'retracted' ? 'report is entered-in-error (retracted)' : state === 'none' ? 'no report: needs a read' : `report is ${state}, not signed` }; out.push(row); continue; }
        const m = mentions(text, VOCAB);
        const findings = Object.keys(m).filter((k) => m[k].state === 'mentioned' && !DEVICES.includes(k));
        const actionHits = phraseHits(text, rules.action); const normalHits = phraseHits(text, rules.normal);
        Object.assign(row, { critical_flag: critical, action_phrases: actionHits, normal_phrases: normalHits, findings_mentioned: findings, devices_mentioned: Object.keys(m).filter((k) => m[k].state === 'mentioned' && DEVICES.includes(k)), proposed: propose({ critical, actionHits, normalHits, findings }) });
        out.push(row);
      }
    }
    const count = (b) => out.filter((x) => x.proposed.bucket === b).length;
    return {
      defaults: { modality: args.modality || 'all', body_part: args.body_part || 'all', rules: args.rules ? 'caller' : 'default (see rules_used)' },
      reports: out, not_found: notFound,
      proposed_counts: { 'needs-action': count('needs-action'), abnormal: count('abnormal'), normal: count('normal'), unclear: count('unclear'), 'not triageable': count('not triageable') },
      proposed_needs_action: out.filter((x) => x.proposed.bucket === 'needs-action').map((x) => x.accession),
      rules_used: { ...rules, order: 'critical flag > action phrase > normal phrase with no finding > any finding > unclear', negated_action: 'sentences like "no critical finding" are ignored' },
      caveats: [
        'Buckets are PROPOSALS from a text rule over what the report says; a person confirms each using the quotes. Nothing reads images.',
        '"recommend"/"follow-up" phrases put a report in needs-action under the default rule; narrow rules.action if routine recommendations should count as abnormal.',
        'Retracted, draft and unreported studies are listed as not triageable rather than guessed.',
      ],
    };
  },
}];
