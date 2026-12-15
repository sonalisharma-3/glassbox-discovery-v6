// imaging.report_timeline — read-only ledger of what each imaging REPORT says over time, for one patient.
// For every study (oldest first) it shows report state (signed / draft / RETRACTED = entered-in-error /
// none), and which terms from a stated vocabulary the report TEXT mentions, as present or negated,
// with the sentence quoted. Compared with the previous study that has a usable report it lists terms
// newly mentioned and no longer mentioned. This reads text only: it does not look at or interpret images,
// and a term not mentioned is "not mentioned", never "absent".
import { ToolError } from '../lib/client.mjs';
import { shown } from '../lib/record.mjs';

/** Stated default vocabulary (label -> patterns). Overridable per call with `vocabulary`. */
export const VOCAB = {
  nodule_or_mass: ['nodule', 'nodules', 'mass', 'masses', 'metasta'],
  consolidation_or_opacity: ['consolidation', 'opacity', 'opacities', 'airspace disease', 'infiltrate'],
  atelectasis: ['atelectasis', 'atelectatic', 'collapse'],
  pleural_effusion: ['pleural effusion', 'effusion', 'effusions'],
  pneumothorax: ['pneumothorax', 'pneumothoraces'],
  pulmonary_edema: ['edema', 'oedema', 'vascular congestion', 'interstitial opacities'],
  cardiomegaly: ['cardiomegaly', 'enlarged heart', 'cardiac silhouette is enlarged', 'heart size is enlarged'],
  hilar_or_mediastinal_abnormality: ['hilar', 'mediastinal widening', 'paratracheal', 'lymphadenopathy', 'mediastinum is widened'],
  fracture: ['fracture'],
  endotracheal_tube: ['endotracheal tube', 'ett', 'et tube'],
  tracheostomy: ['tracheostomy', 'trach tube'],
  central_venous_catheter: ['central venous', 'central line', 'cvc', 'subclavian', 'internal jugular', 'ij line', 'venous line'],
  picc: ['picc'],
  port: ['port-a-cath', 'portacath', 'chest port', 'port '],
  swan_ganz: ['swan', 'pulmonary artery catheter'],
  chest_tube: ['chest tube', 'pleural drain', 'thoracostomy'],
  enteric_tube: ['enteric tube', 'feeding tube', 'nasogastric', 'ng tube', 'og tube', 'dobhoff', 'enteric feeding'],
  pacemaker_or_icd: ['pacemaker', 'pacer', 'icd', 'defibrillator'],
  sternotomy_wires: ['sternotomy', 'sternal wires'],
  surgical_clips: ['surgical clips', 'clips'],
};
const POST = /^[^.;:]{0,30}\b(resolved|removed|has resolved|no longer (seen|present|visible)|cleared)\b/i;
const NOT_NEG = /\bno (significant |interval |appreciable )?(change|increase|decrease)\b[^.;:]{0,40}$/i;
const NEG = /\b(no|without|negative for|free of|resolved|removed|no evidence of|not seen|absent)\b[^.;:]{0,40}$/i;
const sentences = (t) => String(t || '').replace(/\s+/g, ' ').split(/(?<=[.;])\s+|\n|\s(?=\d\.\s)/).map((s) => s.trim()).filter(Boolean);

/** Mentions of each vocabulary label in text: { label: { state: 'mentioned'|'negated', quote } }. */
export function mentions(text, vocab = VOCAB) {
  const out = {};
  for (const s of sentences(text)) {
    const low = ` ${s.toLowerCase()} `;
    for (const [label, pats] of Object.entries(vocab)) {
      for (const p of pats) {
        const t = p.trim(); const i = low.search(new RegExp(`[^a-z]${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${t.length <= 4 ? '(?![a-z])' : ''}`));
        if (i < 0) continue;
        const before = low.slice(0, i + 1); const state = (NEG.test(before) && !NOT_NEG.test(before)) || POST.test(low.slice(i + 1 + t.length)) ? 'negated' : 'mentioned';
        if (!out[label] || (out[label].state === 'negated' && state === 'mentioned')) out[label] = { state, quote: s };
        break;
      }
    }
  }
  return out;
}

export function reportState(r) {
  if (!r) return 'none';
  if (r.status === 'entered-in-error') return 'retracted';
  if (['final', 'amended', 'corrected', 'appended'].includes(r.status)) return 'signed';
  return r.status || 'unknown';
}

export default [{
  name: 'imaging.report_timeline',
  description: 'Read-only ledger, oldest first, of one patient\'s imaging studies and what each REPORT\'s text mentions from a stated vocabulary (findings and devices), as mentioned or negated with the quoted sentence; report state is signed / draft / retracted (entered-in-error) / none, and retracted reports are excluded from comparisons. For each study it lists terms newly mentioned or no longer mentioned versus the previous study with a usable report. Text only: no image interpretation; "not mentioned" is not "absent".',
  annotations: { readOnlyHint: true },
  friction: ['F90', 'F91', 'F92'],
  inputSchema: { type: 'object', required: ['patient'], properties: {
    patient: { type: 'string', description: 'MRN' },
    modality: { type: 'string', description: 'CT, MR, US, NM, XR (CR/DX). Default: all.' },
    body_part: { type: 'string', description: 'Substring of body part or description, e.g. "chest". Default: all.' },
    vocabulary: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } }, description: 'label -> patterns; replaces the default vocabulary.' },
    include_addenda: { type: 'boolean', description: 'Default true: signed addenda text is read with the report.' },
  } },
  example: { patient: 'MRN-0001', modality: 'XR', body_part: 'chest' },
  async run(args, { api }) {
    if (!args.patient) throw new ToolError(400, 'patient (MRN) is required');
    const vocab = args.vocabulary || VOCAB;
    const fam = (m) => (['CR', 'DX', 'XR'].includes(m) ? 'XR' : m);
    const wl = await api.get('/api/pacs/worklist', { queue: 'all', all: '1' });
    let rows = (wl.rows || []).filter((r) => r.patient?.mrn === args.patient);
    const total = rows.length;
    if (args.modality) rows = rows.filter((r) => fam(r.modality) === fam(String(args.modality).toUpperCase()));
    if (args.body_part) rows = rows.filter((r) => `${r.bodyPart || ''} ${r.description || ''}`.toLowerCase().includes(String(args.body_part).toLowerCase()));
    rows.sort((a, b) => String(a.started).localeCompare(String(b.started)));
    const studies = []; let prev = null;
    for (const r of rows) {
      const d = await api.get(`/api/pacs/studies/${r.id}`);
      const rep = d.report || null; const state = reportState(rep);
      const addenda = args.include_addenda === false ? [] : (d.addenda || []).filter((a) => reportState(a) === 'signed');
      const text = [rep?.conclusion, (rep?.extension || []).find((e) => /report-findings/.test(e.url))?.valueString, ...addenda.map((a) => a.conclusion)].filter(Boolean).join('\n');
      const m = state === 'signed' || state === 'retracted' ? mentions(text, vocab) : {};
      const usable = state === 'signed';
      const row = {
        study: `ImagingStudy/${r.id}`, accession: r.accession || null, date: shown(r.started) || null, modality: r.modality, description: r.description || null,
        views: (r.series || []).map((s) => s.description).filter(Boolean), images: r.instanceCount,
        report_state: state, report_issued: shown(rep?.issued) || null, signed_addenda: addenda.length,
        mentions: usable ? m : {},
        ...(state === 'retracted' ? { retracted_report_mentions: m, retracted_note: 'Report is entered-in-error (retracted). Its text is shown for context only and is not used in comparisons.' } : {}),
        compared_with: usable && prev ? prev.accession || prev.study : null,
      };
      if (usable && prev) {
        const now = Object.keys(m).filter((k) => m[k].state === 'mentioned'); const before = Object.keys(prev.mentions).filter((k) => prev.mentions[k].state === 'mentioned');
        row.newly_mentioned = now.filter((k) => !before.includes(k));
        row.no_longer_mentioned = before.filter((k) => !now.includes(k));
        row.still_mentioned = now.filter((k) => before.includes(k));
      }
      if (!usable) row.needs_read = state === 'none' || state === 'retracted' ? 'no usable report: this study needs a radiologist read of the images' : `report is ${state}, not signed`;
      studies.push(row);
      if (usable) prev = row;
    }
    return {
      patient: args.patient, defaults: { modality: args.modality || 'all', body_part: args.body_part || 'all', vocabulary: args.vocabulary ? 'caller' : 'default (see vocabulary_used)', include_addenda: args.include_addenda !== false },
      studies_on_record: total, listed: studies.length, studies,
      unread_or_retracted: studies.filter((s) => s.needs_read).map((s) => ({ accession: s.accession, date: s.date, state: s.report_state })),
      vocabulary_used: vocab,
      caveats: [
        'Text mentions only: nothing here reads or interprets images. A term not mentioned is "not mentioned", not "absent"; "lines and tubes unchanged" style phrases do not name devices.',
        'Negation is a simple cue window before the term ("no", "without", "removed", ...); check the quoted sentence.',
        'Comparisons skip retracted, draft and unreported studies and use the previous study with a signed report.',
      ],
    };
  },
}];
