// Fake platform API for tests: placeholder data only.
export const PID = '00000000-0000-4000-8000-000000000001';
const LAB = 'urn:test:labitems';
export function obs(id, name, code, value, unit, when, { low, high, specimen = 'S1', enc = 'E1' } = {}) {
  return { resourceType: 'Observation', id, status: 'final', category: [{ coding: [{ code: 'laboratory' }] }], code: { coding: [{ system: LAB, code, display: name }] },
    valueQuantity: value === null ? undefined : { value, unit }, referenceRange: low !== undefined ? [{ low: { value: low, unit }, high: { value: high, unit } }] : undefined,
    effectiveDateTime: when, subject: { reference: `Patient/${PID}` }, specimen: { reference: `Specimen/${specimen}` }, encounter: { reference: `Encounter/${enc}` } };
}
export function baseChart(extra = []) {
  return [
    { resourceType: 'Patient', id: PID, birthDate: '2000-01-01', gender: 'female', identifier: [{ type: { coding: [{ code: 'MR' }] }, value: 'MRN-0001' }] },
    { resourceType: 'Specimen', id: 'S1', type: { coding: [{ code: 'Blood' }] } },
    { resourceType: 'Specimen', id: 'S2', type: { coding: [{ code: 'Urine' }] } },
    { resourceType: 'Encounter', id: 'E1', status: 'finished', class: { code: 'IMP' }, period: { start: '2100-01-01T00:00:00-05:00', end: '2100-01-05T00:00:00-05:00' } },
    ...extra,
  ];
}
export function fakeFetch(resources, { writes = [] } = {}) {
  return async (url, init = {}) => {
    const u = new URL(url);
    const ok = (body) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
    if (init.method && init.method !== 'GET') { writes.push({ method: init.method, path: u.pathname, body: init.body ? JSON.parse(init.body) : null, branch: u.searchParams.get('_branch'), headers: init.headers }); return ok({ id: 'new-1', resourceType: 'X', ...(init.body ? JSON.parse(init.body) : {}) }); }
    if (u.pathname.endsWith('/$everything')) return ok({ entry: resources.map((r) => ({ resource: r })) });
    const m = u.pathname.match(/^\/fhir\/R4\/(\w+)(?:\/([^/]+))?$/);
    if (m && m[2]) { const r = resources.find((x) => x.resourceType === m[1] && x.id === m[2]); return r ? ok(r) : { ok: false, status: 404, text: async () => JSON.stringify({ error: 'not found' }) }; }
    if (m) {
      let rows = resources.filter((x) => x.resourceType === m[1]);
      const ident = u.searchParams.get('identifier'); if (ident) rows = rows.filter((r) => (r.identifier || []).some((i) => i.value === ident));
      return ok({ entry: rows.map((r) => ({ resource: r })) });
    }
    return ok({});
  };
}
export const ctxHeaders = { 'x-role': 'physician', 'x-user-id': 'test' };
