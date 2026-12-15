import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../../server/agent-native/index.mjs';
import { lengthMm } from '../../server/agent-native/tools/imaging_annotate.mjs';
import { PID, baseChart, ctxHeaders } from './helpers.mjs';

const STUDY = { id: 'st1', accession: 'ACC-0001', started: 'YYYY-MM-DD', description: 'CT test', patient: { id: PID, mrn: 'MRN-0001' }, series: [{ uid: '1.2.3', number: 7, description: 's', frames: 50 }] };
function fetchImpl(writes) {
  const pat = baseChart()[0];
  return async (url, init = {}) => {
    const u = new URL(url); const ok = (b) => ({ ok: true, status: 200, text: async () => JSON.stringify(b) });
    if (init.method === 'POST') { const b = JSON.parse(init.body); writes.push({ path: u.pathname, body: b, branch: u.searchParams.get('_branch') }); return ok({ id: 'o1', kind: b.kind, value: b.mm ?? null, unit: b.mm ? 'mm' : null, frame: b.frame, by: 'test', at: 'now' }); }
    if (u.pathname === '/fhir/R4/Patient') return ok({ entry: [{ resource: pat }] });
    if (u.pathname === '/api/pacs/studies/st1') return ok({ study: STUDY });
    if (u.pathname === '/api/pacs/studies/st2') return ok({ study: { ...STUDY, id: 'st2', patient: { id: 'other', mrn: 'MRN-0002' } } });
    return { ok: false, status: 404, text: async () => '{}' };
  };
}
const call = (args, branch = 'b', writes = []) => callTool('imaging.save_annotation', { patient: 'MRN-0001', study: 'st1', image: 10, points: [[0, 0], [30, 40]], ...args }, { headers: ctxHeaders, branch, base: 'http://x', fetchImpl: fetchImpl(writes) });

test('lengthMm uses row/col spacing', () => { assert.equal(lengthMm([[0, 0], [30, 40]], 0.5), 25); assert.equal(lengthMm([[0, 0], [10, 0]], [1, 0.7]), 7); });

test('dry run by default; commit needs confirm; echo; frame is image-1', async () => {
  const w = [];
  const r1 = (await call({ kind: 'length', pixel_spacing_mm: 0.5 }, 'b', w)).result;
  assert.equal(r1.dry_run, true); assert.equal(r1.length_mm, 25); assert.equal(w.length, 0);
  assert.equal(r1.echo.patient.mrn, 'MRN-0001'); assert.equal(r1.would_save.frame, 9); assert.equal(r1.would_save.series, '1.2.3');
  const r2 = (await call({ kind: 'arrow', note: 'key image', dry_run: false }, 'b', w)).result;
  assert.equal(r2.dry_run, true); assert.equal(w.length, 0); // no confirm
  const r3 = (await call({ kind: 'arrow', note: 'key image', dry_run: false, confirm: true }, 'b', w)).result;
  assert.equal(r3.dry_run, false); assert.equal(w.length, 1); assert.equal(w[0].branch, 'b'); assert.equal(w[0].path, '/api/pacs/studies/st1/annotations');
});

test('refuses main, wrong patient, bad image, unknown kind', async () => {
  const errs = [];
  for (const [a, br] of [[{ kind: 'arrow' }, 'main'], [{ kind: 'arrow', study: 'st2' }, 'b'], [{ kind: 'arrow', image: 99 }, 'b'], [{ kind: 'ellipse' }, 'b'], [{ kind: 'length' }, 'b']]) {
    const r = await call({ ...a, dry_run: false, confirm: true }, br).catch((e) => ({ error: e.message }));
    errs.push(r.error || r.result?.error || null);
  }
  assert.ok(errs.every(Boolean), JSON.stringify(errs));
});
