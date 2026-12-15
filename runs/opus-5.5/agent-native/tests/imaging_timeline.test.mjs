import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../../server/agent-native/index.mjs';
import { mentions, reportState } from '../../server/agent-native/tools/imaging_timeline.mjs';
import { ctxHeaders } from './helpers.mjs';

test('mentions: present vs negated, short-term boundaries, quote kept', () => {
  const m = mentions('Portable view. Small left pleural effusion. No pneumothorax. ETT tip 4 cm above carina.');
  assert.equal(m.pleural_effusion.state, 'mentioned'); assert.equal(m.pneumothorax.state, 'negated');
  assert.equal(m.endotracheal_tube.state, 'mentioned'); assert.match(m.endotracheal_tube.quote, /ETT tip/);
  assert.equal(m.port, undefined, '"portable" is not a port');
  assert.equal(reportState({ status: 'entered-in-error' }), 'retracted'); assert.equal(reportState(null), 'none');
});

const rows = [
  { id: 's1', accession: 'ACC-1', started: '2100-01-01T10:00:00Z', modality: 'DX', description: 'CHEST', patient: { mrn: 'MRN-0001' } },
  { id: 's2', accession: 'ACC-2', started: '2100-01-02T10:00:00Z', modality: 'DX', description: 'CHEST', patient: { mrn: 'MRN-0001' } },
  { id: 's3', accession: 'ACC-3', started: '2100-01-03T10:00:00Z', modality: 'DX', description: 'CHEST', patient: { mrn: 'MRN-0001' } },
  { id: 's4', accession: 'ACC-4', started: '2100-01-04T10:00:00Z', modality: 'DX', description: 'CHEST', patient: { mrn: 'MRN-0001' } },
];
const reports = {
  s1: { status: 'final', conclusion: 'Right pleural effusion. Enteric tube in stomach.' },
  s2: { status: 'entered-in-error', conclusion: 'Large pneumothorax.' },
  s3: { status: 'final', conclusion: 'Right pleural effusion resolved. New right lower lobe consolidation. Enteric tube unchanged.' },
  s4: null,
};
const f = async (url, init = {}) => {
  const u = new URL(url); const ok = (b) => ({ ok: true, status: 200, text: async () => JSON.stringify(b) });
  if ((init.method || 'GET') !== 'GET') throw new Error('write attempted');
  if (u.pathname === '/api/pacs/worklist') return ok({ rows });
  const m = u.pathname.match(/^\/api\/pacs\/studies\/(\w+)$/); if (m) return ok({ report: reports[m[1]], addenda: [] });
  return { ok: false, status: 404, text: async () => '{}' };
};
test('tool: retracted excluded from comparison, changes vs previous signed, unread listed', async () => {
  const r = (await callTool('imaging.report_timeline', { patient: 'MRN-0001', modality: 'XR' }, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: f })).result;
  assert.equal(r.listed, 4);
  const s2 = r.studies[1]; assert.equal(s2.report_state, 'retracted'); assert.deepEqual(s2.mentions, {}); assert.equal(s2.retracted_report_mentions.pneumothorax.state, 'mentioned');
  const s3 = r.studies[2]; assert.equal(s3.compared_with, 'ACC-1');
  assert.deepEqual(s3.newly_mentioned, ['consolidation_or_opacity']); assert.deepEqual(s3.no_longer_mentioned, ['pleural_effusion']);
  assert.deepEqual(r.unread_or_retracted.map((x) => x.accession), ['ACC-2', 'ACC-4']);
});
test('"no change in X" keeps X mentioned', () => {
  const m = mentions('1. NO CHANGE IN BILATERAL PATCHY AIR SPACE OPACITIES. No interval change in small effusions.');
  assert.equal(m.consolidation_or_opacity.state, 'mentioned'); assert.equal(m.pleural_effusion.state, 'mentioned');
});
