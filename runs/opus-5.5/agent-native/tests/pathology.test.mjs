import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../../server/agent-native/index.mjs';
import { polygonAreaPx, summarise } from '../../server/agent-native/tools/pathology.mjs';
import { PID, baseChart, ctxHeaders } from './helpers.mjs';

const sq = (x, y, s) => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
// mpp 1 µm/px: a 1000 px square = 1 mm2
const ANN = [
  { id: 'a1', kind: 'polygon', points: sq(0, 5000, 2000), value: 4e6, unit: 'um2', class: 'tissue', by: 'someone', method: 'Detect tissue', params: { level: 2 } },
  { id: 'a2', kind: 'polygon', points: sq(0, 100, 1000), value: 1e6, unit: 'um2', class: 'tissue', by: 'someone' },
  { id: 'a3', kind: 'polygon', points: sq(0, 9000, 500), value: 0.25e6, unit: 'um2', class: 'tissue', by: 'someone' },
  { id: 'a4', kind: 'polygon', points: sq(100, 5100, 100), value: 9e9, unit: 'um2', class: 'tumour', parent: 'a1', by: 'someone' },
  { id: 'a5', kind: 'ruler', points: [[0, 0], [10, 0]], value: 10, unit: 'um', by: 'me' },
];
test('polygonAreaPx', () => assert.equal(polygonAreaPx(sq(0, 0, 10)), 100));
test('summarise: threshold, top-to-bottom order, nested excluded, mismatch visible', () => {
  const s = summarise(ANN, { mpp: 1, width: 10000, height: 10000, minMm2: 0.5 });
  assert.equal(s.fragments.count, 2);
  assert.deepEqual(s.fragments.items.map((f) => [f.position, f.area_mm2]), [['top', 1], ['bottom', 4]]);
  assert.equal(s.fragments.total_mm2, 5);
  assert.equal(s.fragments.excluded_small[0].area_mm2, 0.25);
  assert.equal(s.fragments.nested_not_counted, 1);
  assert.equal(s.rows.find((r) => r.id === 'Observation/a4').area_mm2_stored, 9000);
  assert.equal(summarise(ANN, { mpp: 1, width: 1, height: 1, minMm2: 0.5, classes: ['none'] }).fragments.count, 0);
});
test('tool: loose slide, notes on authors and mismatch, explicit none', async () => {
  const pat = baseChart()[0];
  const f = async (url) => { const u = new URL(url); const ok = (b) => ({ ok: true, status: 200, text: async () => JSON.stringify(b) });
    if (u.pathname === '/fhir/R4/Patient') return ok({ entry: [{ resource: pat }] });
    if (u.pathname === '/api/pathology/worklist') return ok({ looseSlides: [{ id: 'sl1', name: 'slide.svs', patient: { id: PID } }], rows: [] });
    if (u.pathname === '/pathology/slides/sl1/info') return ok({ mpp: 1, width: 10000, height: 10000, levels: [{ width: 10000, height: 10000 }] });
    if (u.pathname === '/api/pathology/slides/sl1/annotations') return ok({ annotations: ANN });
    return { ok: false, status: 404, text: async () => '{}' }; };
  const r = (await callTool('pathology.slide_measurements', { patient: 'MRN-0001' }, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: f })).result;
  assert.equal(r.slides[0].fragments.count, 2);
  assert.ok(r.slides[0].notes.some((n) => /differs/.test(n)));
  assert.ok(r.slides[0].notes.some((n) => /authors/.test(n)));
  const r2 = (await callTool('pathology.slide_measurements', { patient: 'MRN-0001', slide: 'zz' }, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: f })).result;
  assert.ok(r2.notes[0].startsWith('No whole-slide images'));
});
