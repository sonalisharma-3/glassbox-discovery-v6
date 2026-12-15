import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../../server/agent-native/index.mjs';
import { signerInfo } from '../../server/agent-native/tools/imaging.mjs';
import { ctxHeaders } from './helpers.mjs';

const row = (id, mrn, status, started) => ({ id, accession: 'ACC-0001', started, modality: 'CT', description: 'CT test', bodyPart: '', priority: 'routine', status, instanceCount: 10, series: [{ number: 1, description: 's', frames: 10 }], lock: null, priorId: null, patient: { mrn } });
const rep = (id, status, who, { critical, addendum } = {}) => ({ resourceType: 'DiagnosticReport', id, status, issued: '2100-01-02T00:00:00Z', resultsInterpreter: who ? [{ display: who }] : undefined, conclusion: 'IMPRESSION TEXT',
  extension: [...(critical != null ? [{ url: 'urn:hospital-desktop:report-critical', valueBoolean: critical }] : []), ...(addendum ? [{ url: 'urn:hospital-desktop:addendum-of', valueReference: { reference: 'DiagnosticReport/r1' } }] : [])] });
const DATA = {
  rows: [row('s1', 'MRN-0001', 'read', '2100-01-01T00:00:00Z'), row('s2', 'MRN-0001', 'draft', '2100-01-03T00:00:00Z'), row('s3', 'MRN-0001', 'unread', '2100-01-02T00:00:00Z'), row('s9', 'MRN-0002', 'unread', '2100-01-01T00:00:00Z')],
  s1: { report: rep('r1', 'final', 'software-agent:physician'), addenda: [rep('r2', 'final', 'radiologist', { addendum: true })] },
  s2: { report: rep('r3', 'preliminary', 'radiologist', { critical: true }), addenda: [] },
  s3: { report: null, addenda: [] },
  ann: { s1: [{ id: 'o1', kind: 'ellipse', value: 100, unit: 'mm2', mean: 12.5, sd: 4, frame: 9, by: 'radiologist', at: '2100-01-02T00:00:00Z' }], s2: [], s3: [] },
};
function fetchImpl(writes) {
  return async (url, init = {}) => {
    const u = new URL(url); const ok = (b) => ({ ok: true, status: 200, text: async () => JSON.stringify(b) });
    if (init.method && init.method !== 'GET') { writes.push(u.pathname); return ok({}); }
    if (u.pathname === '/api/pacs/worklist') return ok({ rows: DATA.rows });
    const m = u.pathname.match(/^\/api\/pacs\/studies\/(\w+)(\/annotations)?$/);
    if (m && m[2]) return ok({ annotations: DATA.ann[m[1]] || [] });
    if (m) return ok(DATA[m[1]]);
    return { ok: false, status: 404, text: async () => '{}' };
  };
}

test('imaging.list_studies: report state, software signer, critical draft, unread, measurements; no writes', async () => {
  const writes = [];
  const r = (await callTool('imaging.list_studies', { patients: ['MRN-0001', 'MRN-0003'] }, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: fetchImpl(writes) })).result;
  const p = r.patients[0];
  assert.equal(p.listed, 3);
  assert.deepEqual(p.studies.map((s) => s.study), ['ImagingStudy/s1', 'ImagingStudy/s3', 'ImagingStudy/s2']); // date order
  const s1 = p.studies[0];
  assert.equal(s1.report.looks_like_software, true); assert.equal(s1.report.role_hint, 'physician');
  assert.ok(s1.flags.some((f) => /software-looking/.test(f))); assert.ok(s1.flags.some((f) => /suggests role "physician"/.test(f)));
  assert.equal(s1.addenda.length, 1); assert.equal(s1.measurements[0].mean_hu, 12.5); assert.equal(s1.measurements[0].image, 10);
  assert.ok(s1.flags.some((f) => /no label/.test(f)));
  assert.ok(p.studies[1].flags.includes('no report (unread)'));
  assert.ok(p.studies[2].flags.some((f) => /critical-finding flag/.test(f)));
  assert.ok(r.patients[1].notes.some((n) => /No imaging studies/.test(n)));
  assert.equal(writes.length, 0);
});

test('signerInfo does not guess', () => {
  assert.deepEqual(signerInfo(null), { signed_by: null, role_hint: null, looks_like_software: false });
  assert.equal(signerInfo('radiologist').looks_like_software, false);
  assert.equal(signerInfo('user-0001').role_hint, null);
});
