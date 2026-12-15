// imaging.save_annotation — save a key-image marker (arrow with note) or a length measurement on one image of a study,
// through the PACS annotations API the viewer itself uses. WRITE tool: dry run by default, echoes the patient,
// needs confirm:true, refuses the main record. It never reads pixels, detects or segments anything, and never
// touches the report.
import { ToolError } from '../lib/client.mjs';
import { resolvePatient, mrnOf } from '../lib/record.mjs';

const KINDS = ['arrow', 'length'];

export function lengthMm(points, spacing) {
  const [[x1, y1], [x2, y2]] = points;
  const [sr, sc] = Array.isArray(spacing) ? spacing : [spacing, spacing];
  return Math.round(Math.hypot((x2 - x1) * sc, (y2 - y1) * sr) * 100) / 100;
}

export default [{
  name: 'imaging.save_annotation',
  description: 'WRITE (dry run by default). Save one annotation on one image of an imaging study, exactly as the viewer would: kind "arrow" (key-image marker with a note, e.g. "nodule 1, right upper lobe") or "length" (two points; the mm value comes from the points x the pixel spacing you give, or an explicit mm you measured — the source is recorded in the note). Points are image pixel coordinates [column,row] on the given image (1-based image number as shown by the viewer). Echoes patient MRN/id, study, accession, series and image; commits only with confirm:true; refuses the main record. Does not read pixels, detect findings, or change any report.',
  annotations: { readOnlyHint: false, destructiveHint: false },
  friction: ['F26', 'F31'],
  inputSchema: { type: 'object', required: ['patient', 'study', 'kind', 'image', 'points'], properties: {
    patient: { type: 'string', description: 'MRN; must own the study' },
    study: { type: 'string', description: 'ImagingStudy id (from imaging.list_studies)' },
    series: { type: 'string', description: 'Series number or UID. Default: the only series; required if the study has several.' },
    kind: { type: 'string', enum: KINDS },
    image: { type: 'number', description: '1-based image number in the series, as the viewer shows "Image N of M"' },
    points: { type: 'array', items: { type: 'array', items: { type: 'number' } }, description: 'Image pixel coordinates [col,row]; arrow: [tail, head]; length: [end1, end2]' },
    pixel_spacing_mm: { description: 'Number or [row, col] in mm, as the viewer overlay shows "Spacing a x b mm"; used to compute length' },
    mm: { type: 'number', description: 'Length you measured yourself; used only if pixel_spacing_mm is not given' },
    note: { type: 'string', description: 'Text shown with the annotation (arrow note / length label)' },
    label: { type: 'string', description: 'Name shown in the measurements list' },
    dry_run: { type: 'boolean', description: 'Default true: validate and show what would be saved' },
    confirm: { type: 'boolean', description: 'Must be true (with dry_run:false) to save' },
  } },
  example: { patient: 'MRN-0001', study: 'STUDY-ID', kind: 'arrow', image: 40, points: [[200, 180], [230, 210]], note: 'key image: finding 1', dry_run: true },
  async run(args, { api }) {
    if (!KINDS.includes(args.kind)) throw new ToolError(400, `kind must be one of ${KINDS.join(', ')}`);
    if (String(api.branch).toLowerCase() === 'main') throw new ToolError(403, 'Refusing to write on the main record; use your branch.');
    const pts = args.points;
    if (!Array.isArray(pts) || pts.length !== 2 || !pts.every((p) => Array.isArray(p) && p.length >= 2 && p.every(Number.isFinite))) throw new ToolError(400, 'points must be two [col,row] pairs of numbers');
    const p = await resolvePatient(api, args.patient);
    const d = await api.get(`/api/pacs/studies/${String(args.study).replace(/^ImagingStudy\//, '')}`);
    const st = d.study;
    if (st.patient?.id !== p.id) throw new ToolError(409, `Study ${st.id} belongs to ${st.patient?.mrn || 'another patient'}, not ${args.patient}. Nothing saved.`);
    const series = args.series ? st.series.find((s) => String(s.number) === String(args.series) || s.uid === args.series) : st.series.length === 1 ? st.series[0] : null;
    if (!series) throw new ToolError(400, `series: give one of ${st.series.map((s) => `${s.number} (${s.description || 'no description'})`).join(', ')}`);
    const count = series.frames || series.instances;
    const image = Number(args.image);
    if (!Number.isInteger(image) || image < 1 || image > count) throw new ToolError(400, `image must be 1..${count} for series ${series.number}`);
    let mm = null; let source = null;
    if (args.kind === 'length') {
      if (args.pixel_spacing_mm != null) { mm = lengthMm(pts, args.pixel_spacing_mm); source = `computed from points x pixel spacing ${JSON.stringify(args.pixel_spacing_mm)} mm`; }
      else if (Number.isFinite(args.mm)) { mm = args.mm; source = 'value supplied by caller'; }
      else throw new ToolError(400, 'length needs pixel_spacing_mm (preferred) or mm');
    }
    const text = [args.note, source && `(${source}; saved by agent-native tool)`].filter(Boolean).join(' ') || null;
    const body = { kind: args.kind, series: series.uid, plane: 'axial', frame: image - 1, points: pts.map((q) => [Number(q[0]), Number(q[1])]), space: 'image', engine: 'canvas', ...(mm != null ? { mm } : {}), text, label: args.label || null };
    const echo = { patient: { mrn: mrnOf(p) || args.patient, id: p.id }, study: `ImagingStudy/${st.id}`, accession: st.accession || null, study_date: st.started || null, description: st.description || null, series: { number: series.number, description: series.description || null }, image: `${image} of ${count}` };
    if (args.dry_run !== false || args.confirm !== true) {
      return { dry_run: true, would_save: body, echo, length_mm: mm, how_to_commit: 'Check the echo, then call again with dry_run:false and confirm:true.' };
    }
    const saved = await api.post(`/api/pacs/studies/${st.id}/annotations`, body);
    return { dry_run: false, saved: { id: `Observation/${saved.id}`, kind: saved.kind, value: saved.value, unit: saved.unit, image: (saved.frame ?? image - 1) + 1, by: saved.by, at: saved.at }, echo, length_mm: mm, note: 'Saved as a preliminary image measurement (the same record the viewer makes). Remove it in the viewer measurements list if wrong.' };
  },
}];
