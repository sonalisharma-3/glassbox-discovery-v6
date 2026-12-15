// pathology.slide_measurements — read-only list of a patient's whole-slide images and the annotations saved on them,
// with who/what made each shape and its area recomputed from the saved outline x the slide's calibration.
// It does not detect tissue or cells; it only measures shapes that already exist on the slide.
import { ToolError } from '../lib/client.mjs';
import { resolvePatient, shown } from '../lib/record.mjs';

const CLOSED = ['area', 'polygon', 'rect', 'ellipse', 'freehand', 'wand'];

/** Shoelace area of a polygon in pixel^2. */
export function polygonAreaPx(pts) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) { const [x1, y1] = pts[i]; const [x2, y2] = pts[(i + 1) % pts.length]; s += x1 * y2 - x2 * y1; }
  return Math.abs(s) / 2;
}
export function outline(a) {
  const p = a.points || [];
  if (a.kind === 'rect' && p.length === 2) return [[p[0][0], p[0][1]], [p[1][0], p[0][1]], [p[1][0], p[1][1]], [p[0][0], p[1][1]]];
  if (a.kind === 'ellipse' && p.length === 2) { const cx = (p[0][0] + p[1][0]) / 2; const cy = (p[0][1] + p[1][1]) / 2; const rx = Math.abs(p[1][0] - p[0][0]) / 2; const ry = Math.abs(p[1][1] - p[0][1]) / 2; return Array.from({ length: 72 }, (_, i) => [cx + rx * Math.cos((i / 72) * 2 * Math.PI), cy + ry * Math.sin((i / 72) * 2 * Math.PI)]); }
  return p.length >= 3 ? p : null;
}
const centroid = (pts) => [pts.reduce((n, p) => n + p[0], 0) / pts.length, pts.reduce((n, p) => n + p[1], 0) / pts.length];
const r3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);

export function summarise(list, { mpp, width, height, minMm2, classes }) {
  const rows = list.map((a) => {
    const o = CLOSED.includes(a.kind) || (a.points?.length >= 3 && a.kind !== 'line') ? outline(a) : null;
    const mm2 = o && mpp ? (polygonAreaPx(o) * mpp * mpp) / 1e6 : null;
    const storedMm2 = a.value != null && /um2/.test(a.unit || '') ? a.value / 1e6 : a.value != null && /mm2/.test(a.unit || '') ? a.value : null;
    const c = o ? centroid(o) : null;
    return {
      id: `Observation/${a.id}`, kind: a.kind, label: a.label || null, class: a.class || null, parent: a.parent ? `Observation/${a.parent}` : null,
      area_mm2_recomputed: r3(mm2), area_mm2_stored: r3(storedMm2),
      value: a.value, unit: a.unit, text: a.text || null,
      centroid_px: c ? c.map(Math.round) : null, centroid_fraction: c && width && height ? [r3(c[0] / width), r3(c[1] / height)] : null,
      by: a.by || null, at: shown(a.at) || null, method: a.method || (a.imported ? `imported from ${a.imported.source}` : 'drawn in the viewer'), params: a.params || null,
    };
  });
  const want = (r) => r.area_mm2_recomputed != null && !r.parent && (!classes?.length || classes.some((k) => String(r.class || r.label || '').toLowerCase() === k.toLowerCase()));
  const shapes = rows.filter(want);
  const kept = shapes.filter((r) => r.area_mm2_recomputed > minMm2).sort((a, b) => a.centroid_px[1] - b.centroid_px[1]);
  const n = kept.length;
  const pos = (i) => (n === 1 ? 'only' : n === 3 ? ['top', 'middle', 'bottom'][i] : i === 0 ? 'top' : i === n - 1 ? 'bottom' : `middle-${i}`);
  return {
    rows,
    fragments: {
      rule: `top-level closed shapes${classes?.length ? ` of class ${classes.join('/')}` : ''} with recomputed area > ${minMm2} mm2, ordered top to bottom by centroid in level-0 pixels (as the slide is stored, before any viewer rotation)`,
      count: n,
      items: kept.map((r, i) => ({ position: pos(i), area_mm2: r.area_mm2_recomputed, stored_mm2: r.area_mm2_stored, id: r.id, by: r.by, method: r.method })),
      total_mm2: r3(kept.reduce((s, r) => s + r.area_mm2_recomputed, 0)),
      excluded_small: shapes.filter((r) => r.area_mm2_recomputed <= minMm2).map((r) => ({ id: r.id, area_mm2: r.area_mm2_recomputed })),
      nested_not_counted: rows.filter((r) => r.parent && r.area_mm2_recomputed != null).length,
    },
  };
}

export default [{
  name: 'pathology.slide_measurements',
  description: 'Read-only. For a patient (MRN): each whole-slide image (size, calibration µm/px, levels) and every annotation saved on it: kind, label/class, stored value, area recomputed from the saved outline x calibration (mm2), centroid, parent shape, author, time, and the method that made it (drawn, tissue detection with its parameters, imported). Also a fragment summary: top-level closed shapes above min_area_mm2 (default 0.5), optionally of given classes (default: any), ordered top to bottom with total area. It measures only shapes that exist; it does not detect tissue or cells.',
  annotations: { readOnlyHint: true },
  friction: ['F35', 'F36', 'F37'],
  inputSchema: { type: 'object', required: ['patient'], properties: {
    patient: { type: 'string', description: 'MRN' },
    slide: { type: 'string', description: 'Optional slide (ImagingStudy) id; default all slides of the patient' },
    min_area_mm2: { type: 'number', description: 'Fragment threshold, default 0.5 (strictly greater)' },
    classes: { type: 'array', items: { type: 'string' }, description: 'Only shapes whose class/label is one of these (e.g. "tissue"); default any closed shape' },
  } },
  example: { patient: 'MRN-0001', min_area_mm2: 0.5, classes: ['tissue'] },
  async run(args, { api }) {
    const p = await resolvePatient(api, args.patient);
    const wl = await api.get('/api/pathology/worklist', { queue: 'all', all: '1' });
    const loose = (wl.looseSlides || []).filter((s) => s.patient?.id === p.id).map((s) => ({ id: s.id, name: s.name, case: null }));
    const inCases = [];
    for (const row of (wl.rows || []).filter((r) => r.patient?.id === p.id)) {
      const c = await api.get(`/api/pathology/cases/${row.id}`).catch(() => null);
      for (const part of c?.tree || c?.parts || []) for (const b of part.blocks || []) for (const s of b.slides || []) if (s.study?.id) inCases.push({ id: s.study.id, name: s.label, case: row.accession || row.id, stain: s.stain });
    }
    let slides = [...loose, ...inCases];
    if (args.slide) slides = slides.filter((s) => s.id === args.slide);
    const minMm2 = Number(args.min_area_mm2 ?? 0.5);
    const out = [];
    for (const s of slides) {
      const info = await api.get(`/pathology/slides/${s.id}/info`);
      const ann = (await api.get(`/api/pathology/slides/${s.id}/annotations`)).annotations || [];
      const sum = summarise(ann, { mpp: info.mpp, width: info.width, height: info.height, minMm2, classes: args.classes });
      const notes = [];
      if (!info.mpp) notes.push('Slide has no calibration (µm/px); areas cannot be computed.');
      if (!ann.length) notes.push('No annotations saved on this slide: nothing to measure. Shapes must be drawn or detected in the viewer first.');
      const mism = sum.rows.filter((r) => r.area_mm2_recomputed != null && r.area_mm2_stored != null && Math.abs(r.area_mm2_recomputed - r.area_mm2_stored) > Math.max(0.01, 0.02 * r.area_mm2_stored));
      if (mism.length) notes.push(`${mism.length} shape(s) whose stored area differs > 2% from the outline recomputation: ${mism.map((r) => r.id).join(', ')}`);
      const authors = [...new Set(ann.map((a) => a.by).filter(Boolean))];
      if (authors.length) notes.push(`Annotation authors on this slide: ${authors.join(', ')}. Check these are your own before reporting them as your measurements.`);
      out.push({ slide: `ImagingStudy/${s.id}`, name: s.name, case: s.case, stain: s.stain || null, width_px: info.width, height_px: info.height, mpp: info.mpp, magnification: info.magnification ?? null, levels: (info.levels || []).map((l) => `${l.width}x${l.height}`), annotations: sum.rows, fragments: sum.fragments, notes });
    }
    if (!out.length) return { patient: { mrn: args.patient, id: p.id }, slides: [], notes: [`No whole-slide images found for ${args.patient}${args.slide ? ` with id ${args.slide}` : ''} on this branch.`] };
    return { patient: { mrn: args.patient, id: p.id }, slides: out, caveat: 'Areas are geometry on saved shapes (shoelace on level-0 pixels x µm/px squared). Whether a shape outlines tissue correctly is a human judgement.' };
  },
}];
