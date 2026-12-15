import { resolvePatient, chart, mrnOf, shown, display, refId, zoneNote } from '../lib/record.mjs';

export default [{
  name: 'patient.resolve',
  description: 'Resolve one or more MRNs (or Patient ids) to the Patient id, demographics, the record time offset, and a compact list of encounters (class, start, end). Use before any other tool when you only have an MRN.',
  annotations: { readOnlyHint: true },
  friction: ['F6'],
  inputSchema: { type: 'object', properties: { patients: { type: 'array', items: { type: 'string' }, description: 'MRNs or Patient ids' }, patient: { type: 'string' } } },
  example: { patients: ['MRN-0001', 'MRN-0002'] },
  async run(args, { api, cache }) {
    const list = args.patients || (args.patient ? [args.patient] : []);
    const out = [];
    for (const q of list) {
      try {
        const p = await resolvePatient(api, q);
        const c = await chart(api, p.id, cache);
        const encounters = c.of('Encounter').map((e) => ({
          id: `Encounter/${e.id}`, class: e.class?.code || display(e.class) || null, class_display: e.class?.display || null,
          type: display(e.type) || null, start: shown(e.period?.start), end: shown(e.period?.end),
          status: e.status, part_of: e.partOf?.reference || null,
          admit_source: display(e.hospitalization?.admitSource) || null, discharge: display(e.hospitalization?.dischargeDisposition) || null,
        })).sort((a, b) => String(a.start).localeCompare(String(b.start)));
        const counts = {}; for (const r of c.all) counts[r.resourceType] = (counts[r.resourceType] || 0) + 1;
        out.push({ query: q, id: p.id, mrn: mrnOf(p), birthDate: p.birthDate ?? null, gender: p.gender ?? null, deceased: p.deceasedDateTime || p.deceasedBoolean || null,
          record_offset: c.offset, resource_counts: counts, encounters,
          coverage: c.of('Coverage').map((cv) => ({ id: `Coverage/${cv.id}`, payor: cv.payor?.[0]?.display || refId(cv.payor?.[0]) || null, type: display(cv.type) || null, status: cv.status, order: cv.order ?? null })) });
      } catch (e) { out.push({ query: q, error: e.message, status: e.status || 500 }); }
    }
    return { patients: out, time_zone: zoneNote() };
  },
}];
