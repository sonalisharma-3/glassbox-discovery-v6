// imaging.list_studies — read-only overview of a patient's imaging studies with report state and provenance.
// Uses the PACS HTTP API (/api/pacs/...) with the caller's own identity; it never opens a reading lock,
// never drafts, signs or amends a report, and never creates or removes measurements.
import { ToolError } from '../lib/client.mjs';
import { shown } from '../lib/record.mjs';

const SIGNED = ['final', 'amended', 'corrected', 'appended'];
const ROLE_WORDS = ['radiologist', 'physician', 'nurse', 'pathologist', 'technologist', 'resident', 'admin', 'pharmacist', 'coder', 'scheduler'];
const SOFTWARE = /(^|[^a-z])(agent|auto|bot|tool|import|system|script|ai)([^a-z]|$)/i;
const ext = (r, url) => (r?.extension || []).find((e) => e.url === url);

/** What can be said about who signed, without guessing. The report stores only an identity string. */
export function signerInfo(id) {
  if (!id) return { signed_by: null, role_hint: null, looks_like_software: false };
  const low = String(id).toLowerCase();
  const role = ROLE_WORDS.find((w) => low.includes(w)) || null;
  return { signed_by: id, role_hint: role, looks_like_software: SOFTWARE.test(low) };
}

export function reportSummary(r, { textChars = 400 } = {}) {
  if (!r) return null;
  const who = r.resultsInterpreter?.[0]?.display || r.performer?.[0]?.display || null;
  const cut = (s) => (s == null ? null : String(s).length > textChars ? `${String(s).slice(0, textChars)}…` : String(s));
  return {
    id: `DiagnosticReport/${r.id}`,
    status: r.status,
    signed: SIGNED.includes(r.status),
    issued: shown(r.issued) || null,
    ...signerInfo(who),
    critical_flag: ext(r, 'urn:hospital-desktop:report-critical')?.valueBoolean ?? null,
    technique: cut(ext(r, 'urn:hospital-desktop:report-technique')?.valueString),
    findings: cut(ext(r, 'urn:hospital-desktop:report-findings')?.valueString),
    impression: cut(r.conclusion),
  };
}

export function measurementRow(a) {
  return {
    id: `Observation/${a.id}`, kind: a.kind, value: a.value, unit: a.unit,
    mean_hu: a.mean ?? null, sd: a.sd ?? null, label: a.label || null, note: a.text || null,
    series: a.series || null, image: Number.isFinite(a.frame) ? a.frame + 1 : null,
    by: a.by || null, at: shown(a.at) || null,
  };
}

export default [{
  name: 'imaging.list_studies',
  description: 'Read-only. For one or more patients (MRN), list every imaging study with date, modality, description, accession, worklist state (unread / draft / read), the primary report (status, issued, signer identity, whether that identity looks like software, critical-finding flag, technique/findings/impression excerpts), all addenda, and the measurements saved on the study (kind, value, mean HU and SD for regions, image number, author, time). Flags reports signed by software-looking identities, drafts with the critical flag pre-set, studies with no report, and measurements with no label. It never opens a reading lock and never drafts, signs or amends anything.',
  annotations: { readOnlyHint: true },
  friction: ['F24', 'F25', 'F26', 'F27'],
  inputSchema: { type: 'object', required: ['patients'], properties: {
    patients: { type: 'array', items: { type: 'string' }, description: 'MRNs (e.g. "MRN-0001")' },
    modality: { type: 'string', description: 'Optional filter: CT, MR, US, NM, XR (CR/DX), or a raw modality code. Default: all.' },
    include_measurements: { type: 'boolean', description: 'Default true.' },
    text_chars: { type: 'number', description: 'Report text excerpt length; default 400, 0 = no text.' },
  } },
  example: { patients: ['MRN-0001'], modality: 'CT' },
  async run(args, { api }) {
    if (!Array.isArray(args.patients) || !args.patients.length) throw new ToolError(400, 'patients: give at least one MRN');
    const wl = await api.get('/api/pacs/worklist', { queue: 'all', all: '1' });
    const fam = (m) => (['CR', 'DX', 'XR'].includes(m) ? 'XR' : m);
    const textChars = args.text_chars ?? 400;
    const withMeas = args.include_measurements !== false;
    const out = [];
    for (const mrn of args.patients) {
      let rows = (wl.rows || []).filter((r) => r.patient?.mrn === mrn);
      const totalForPatient = rows.length;
      if (args.modality) rows = rows.filter((r) => fam(r.modality) === fam(String(args.modality).toUpperCase()));
      rows.sort((a, b) => String(a.started).localeCompare(String(b.started)));
      const studies = []; const notes = [];
      for (const r of rows) {
        const d = await api.get(`/api/pacs/studies/${r.id}`);
        const report = reportSummary(d.report, { textChars });
        const addenda = (d.addenda || []).map((x) => reportSummary(x, { textChars }));
        const meas = withMeas ? ((await api.get(`/api/pacs/studies/${r.id}/annotations`)).annotations || []).map(measurementRow) : null;
        const flags = [];
        if (!report) flags.push('no report (unread)');
        if (report && !report.signed) flags.push(`report is ${report.status}, not signed`);
        if (report?.looks_like_software) flags.push(`primary report signed by a software-looking identity "${report.signed_by}"; review whether a human radiologist verified it`);
        if (report?.signed && report.role_hint && report.role_hint !== 'radiologist') flags.push(`signer identity suggests role "${report.role_hint}" (role is not stored on the report; inferred from the identity string)`);
        if (report?.signed && !report.signed_by) flags.push('report is signed but no signer is recorded (imported or system report)');
        if (report && !report.signed && report.critical_flag) flags.push('draft has the critical-finding flag set; check before signing');
        for (const a of addenda) if (a?.looks_like_software) flags.push(`addendum ${a.id} signed by software-looking identity "${a.signed_by}"`);
        if (meas?.some((m) => !m.label)) flags.push(`${meas.filter((m) => !m.label).length} saved measurement(s) have no label`);
        studies.push({
          study: `ImagingStudy/${r.id}`, accession: r.accession || null, date: shown(r.started) || null, modality: r.modality,
          description: r.description || null, body_part: r.bodyPart || null, priority: r.priority, worklist_state: r.status,
          images: r.instanceCount, series: (r.series || []).map((s) => ({ number: s.number, description: s.description, images: s.frames || s.instances })),
          prior_study: r.priorId ? `ImagingStudy/${r.priorId}` : null, reading_lock: r.lock ? { by: r.lock.by, at: shown(r.lock.at) } : null,
          report, addenda, measurements: meas, flags,
        });
      }
      if (!totalForPatient) notes.push(`No imaging studies found for ${mrn} on this branch.`);
      else if (!rows.length) notes.push(`${totalForPatient} studies on record but none match modality ${args.modality}.`);
      if (withMeas && studies.length && studies.every((s) => !s.measurements.length)) notes.push('No saved measurements on any listed study (measurements are only stored when drawn in the viewer).');
      out.push({ mrn, studies_on_record: totalForPatient, listed: studies.length, studies, notes });
    }
    return {
      patients: out,
      caveat: 'Read-only listing. Report text excerpts are as written; nothing here interprets images. "looks_like_software" is a pattern on the identity string only, not proof of how the report was produced.',
    };
  },
}];
