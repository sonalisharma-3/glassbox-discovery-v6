// Placeholder chart used by the tests. Nothing here comes from a real record.
export const lab = (id, name, code, value, time, extra = {}) => ({
  resourceType: 'Observation', id, status: 'final', meta: { versionId: '1' },
  category: [{ coding: [{ code: 'laboratory' }] }], code: { coding: [{ system: 'urn:test:lab', code, display: name }] },
  subject: { reference: 'Patient/p1' }, effectiveDateTime: time,
  ...(typeof value === 'number' ? { valueQuantity: { value, unit: extra.unit || 'unit/L' } } : { valueString: value }),
  ...(extra.range ? { referenceRange: [{ low: { value: extra.range[0], unit: extra.unit || 'unit/L' }, high: { value: extra.range[1], unit: extra.unit || 'unit/L' } }] } : {}),
  ...(extra.interp ? { interpretation: [{ coding: [{ code: extra.interp }] }] } : {}),
  ...(extra.specimen ? { specimen: { reference: `Specimen/${extra.specimen}` } } : {}),
  ...(extra.issued ? { issued: extra.issued } : {}),
});
export const admin = (id, drug, time, extra = {}) => ({
  resourceType: 'MedicationAdministration', id, status: extra.status || 'completed', meta: { versionId: '1' },
  medicationCodeableConcept: { text: drug, coding: [{ system: 'urn:test:drug', code: extra.code || drug.toUpperCase().replace(/\W+/g, '').slice(0, 8), display: drug }] },
  subject: { reference: 'Patient/p1' }, effectiveDateTime: time,
  dosage: { dose: { value: extra.dose ?? 1, unit: extra.unit || 'mg' }, route: { text: extra.route || 'IV' } },
});
export const patient = (id = 'p1', mrn = 'MRN-0001') => ({ resourceType: 'Patient', id, gender: 'female', birthDate: '2050-01-01', identifier: [{ system: 'urn:hospital-desktop:mrn', value: mrn }] });
export const encounter = (id, cls, start, end) => ({ resourceType: 'Encounter', id, status: 'finished', class: { code: cls }, subject: { reference: 'Patient/p1' }, period: { start, end } });

/** A chart with two tests that share the name "Analyte A" (one with a range, one without), same-day repeats and a text result. */
export function sampleChart() {
  return [
    patient(),
    encounter('e1', 'EMER', '2100-03-01T01:00:00Z', '2100-03-01T05:00:00Z'),
    encounter('e2', 'ACUTE', '2100-03-01T04:00:00Z', '2100-03-09T12:00:00Z'),
    lab('o1', 'Analyte A', 'CODE-1', 4.1, '2100-03-02T09:10:00Z', { range: [3.3, 5.1] }),
    lab('o2', 'Analyte A', 'CODE-1', 5.1, '2100-03-02T22:31:00Z', { range: [3.3, 5.1] }),
    lab('o3', 'Analyte A', 'CODE-1', 5.6, '2100-03-03T06:00:00Z', { range: [3.3, 5.1] }),
    lab('o4', 'Analyte A', 'CODE-2', 300, '2100-03-02T12:00:00Z', { specimen: 's-urine' }),
    { resourceType: 'Specimen', id: 's-urine', type: { text: 'Urine' }, subject: { reference: 'Patient/p1' } },
    lab('o5', 'Analyte B', 'CODE-3', 1.2, '2100-03-02T22:31:00Z', { range: [1.6, 2.6], interp: 'L' }),
    lab('o6', 'Analyte B', 'CODE-3', 'NEG', '2100-03-04T08:00:00Z'),
    lab('o7', 'Analyte A, Whole Blood', 'CODE-4', 4.0, '2100-03-02T10:00:00Z', { range: [3.5, 5.0] }),
    admin('a1', 'Drug One 5% Bag', '2100-03-02T10:00:00Z', { dose: 250, unit: 'mL' }),
    admin('a2', 'Drug One 5% Bag', '2100-03-03T10:00:00Z', { dose: 250, unit: 'mL' }),
    admin('a3', 'Drug Two', '2100-03-02T10:05:00Z', { status: 'not-done' }),
    { resourceType: 'Observation', id: 'v1', status: 'final', category: [{ coding: [{ code: 'vital-signs' }] }], code: { text: 'Heart rate' }, effectiveDateTime: '2100-03-02T10:00:00Z', valueQuantity: { value: 80, unit: '/min' } },
  ];
}

/** A stand-in for the platform API: answers the two reads the tools make, from an in-memory chart per patient. */
export function fakeApi(charts = { p1: sampleChart() }, { branch = 'test-branch', role = 'nurse', deny = null } = {}) {
  const calls = [];
  const fail = (status, message) => Object.assign(new Error(message), { status });
  async function resources(path, params = {}) {
    calls.push(`GET ${path}`);
    if (deny) throw fail(deny, `refused (${deny})`);
    if (path === '/fhir/R4/Patient') return Object.values(charts).map((c) => c.find((r) => r.resourceType === 'Patient')).filter((p) => p.identifier.some((i) => i.value === params.identifier));
    const m = /^\/fhir\/R4\/Patient\/([^/]+)\/\$everything$/.exec(path);
    if (m) { const c = charts[decodeURIComponent(m[1])]; if (!c) throw fail(404, 'not found'); return c; }
    throw fail(404, `fake api has no ${path}`);
  }
  async function get(path) {
    calls.push(`GET ${path}`);
    const m = /^\/fhir\/R4\/Patient\/([^/]+)$/.exec(path);
    if (m && charts[m[1]]) return charts[m[1]].find((r) => r.resourceType === 'Patient');
    throw fail(404, `Patient not found at ${path}`);
  }
  return { branch, role, calls, get, resources };
}
