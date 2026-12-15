import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../../server/agent-native/index.mjs';
import { phraseHits, propose, RULES } from '../../server/agent-native/tools/imaging_report_flags.mjs';
import { ctxHeaders } from './helpers.mjs';

test('phraseHits ignores negated action; propose order', () => {
  assert.equal(phraseHits('No critical finding. Lungs are clear.', RULES.action).length, 0);
  assert.equal(phraseHits('Findings communicated to the team.', RULES.action)[0].phrase, 'communicated');
  assert.equal(propose({ critical: true, actionHits: [], normalHits: [], findings: [] }).bucket, 'needs-action');
  assert.equal(propose({ critical: false, actionHits: [], normalHits: [{ phrase: 'no acute' }], findings: [] }).bucket, 'normal');
  assert.equal(propose({ critical: false, actionHits: [], normalHits: [{ phrase: 'no acute' }], findings: ['pleural_effusion'] }).bucket, 'abnormal');
  assert.equal(propose({ critical: false, actionHits: [], normalHits: [], findings: [] }).bucket, 'unclear');
});

const rows = [
  { id: 'a', accession: 'ACC-1', started: '2100-01-01T00:00:00Z', modality: 'DX', description: 'CHEST', patient: { mrn: 'MRN-0001' } },
  { id: 'b', accession: 'ACC-2', started: '2100-01-02T00:00:00Z', modality: 'DX', description: 'CHEST', patient: { mrn: 'MRN-0001' } },
  { id: 'c', accession: 'ACC-3', started: '2100-01-03T00:00:00Z', modality: 'DX', description: 'CHEST', patient: { mrn: 'MRN-0002' } },
  { id: 'd', accession: 'ACC-4', started: '2100-01-04T00:00:00Z', modality: 'CT', description: 'HEAD', patient: { mrn: 'MRN-0002' } },
];
const reps = {
  a: { id: 'r1', status: 'final', conclusion: 'No acute cardiopulmonary process.' },
  b: { id: 'r2', status: 'final', conclusion: 'New right pneumothorax. Findings communicated to the ICU team.' },
  c: { id: 'r3', status: 'entered-in-error', conclusion: 'Normal.' },
  d: { id: 'r4', status: 'final', conclusion: 'Normal head.' },
};
const f = async (url, init = {}) => {
  const u = new URL(url); const ok = (b) => ({ ok: true, status: 200, text: async () => JSON.stringify(b) });
  if ((init.method || 'GET') !== 'GET') throw new Error('write attempted');
  if (u.pathname === '/api/pacs/worklist') return ok({ rows });
  const m = u.pathname.match(/^\/api\/pacs\/studies\/(\w+)$/); if (m) return ok({ report: reps[m[1]], addenda: [] });
  return { ok: false, status: 404, text: async () => '{}' };
};
test('tool: buckets with quotes, retracted not triageable, filters, not found', async () => {
  const r = (await callTool('imaging.report_flags', { patients: ['MRN-0001', 'MRN-0002', 'MRN-0003'], modality: 'XR', body_part: 'chest' }, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: f })).result;
  assert.deepEqual(r.reports.map((x) => [x.accession, x.proposed.bucket]), [['ACC-1', 'normal'], ['ACC-2', 'needs-action'], ['ACC-3', 'not triageable']]);
  assert.deepEqual(r.proposed_needs_action, ['ACC-2']); assert.deepEqual(r.not_found, ['MRN-0003']);
  assert.match(r.reports[1].action_phrases[0].quote, /communicated/);
});
