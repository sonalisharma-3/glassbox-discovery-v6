import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../../server/agent-native/index.mjs';
import { stateAt } from '../../server/agent-native/tools/payer_deadlines.mjs';
import { ctxHeaders } from './helpers.mjs';

const H = 3600e3; const D = 24 * H;
const PT = { std: { deadlines: { standardMs: 7 * D, expeditedMs: 72 * H } }, slow: { deadlines: { standardMs: 15 * D, expeditedMs: 2 * D } } };
const C = [
  { id: 'A1', kind: 'prior-auth', planType: 'slow', urgency: 'standard', receivedAt: '2100-01-01T00:00:00Z', status: 'in-review', history: [] }, // due 01-16
  { id: 'A2', kind: 'prior-auth', planType: 'std', urgency: 'standard', receivedAt: '2100-01-03T00:00:00Z', status: 'denied', decision: { decision: 'denied', at: '2100-01-12T00:00:00Z', auto: true, reason: 'did not decide by the deadline' }, history: [] }, // due 01-10, decided later
  { id: 'A3', kind: 'prior-auth', planType: 'std', urgency: 'expedited', receivedAt: '2100-01-08T00:00:00Z', status: 'approved', decision: { decision: 'approved', at: '2100-01-09T00:00:00Z' }, history: [] }, // decided before
  { id: 'A4', kind: 'prior-auth', planType: 'slow', urgency: 'expedited', receivedAt: '2100-01-09T06:00:00Z', status: 'in-review', history: [{ at: '2100-01-09T07:00:00Z', what: 'info-requested: x' }] }, // due 01-11 06:00
  { id: 'A5', kind: 'prior-auth', planType: 'std', urgency: 'standard', receivedAt: '2100-01-20T00:00:00Z', status: 'in-review', history: [] }, // outside window
  { id: 'A6', kind: 'concurrent', planType: 'std', urgency: 'standard', receivedAt: '2100-01-05T00:00:00Z', status: 'in-review', history: [] },
];
const f = async (url) => { const u = new URL(url); const ok = (b) => ({ ok: true, status: 200, text: async () => JSON.stringify(b) });
  if (u.pathname === '/api/ins/meta') return ok({ planTypes: PT });
  if (u.pathname === '/api/ins/payer/queue') return ok(C.map(({ id, kind, receivedAt }) => ({ id, kind, receivedAt })));
  const m = u.pathname.match(/cases\/(\w+)$/); if (m) return ok(C.find((c) => c.id === m[1]));
  return { ok: false, status: 404, text: async () => '{}' }; };

test('as-of state: later deemed denial counts as open; window; order; due window', async () => {
  const r = (await callTool('payer.auth_deadlines', { as_of: '2100-01-10 12:00', received_from: '2100-01-01', received_to: '2100-01-10' }, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: f })).result;
  assert.deepEqual(r.overdue.map((x) => x.id), ['A2']);
  assert.deepEqual(r.due_within.map((x) => x.id), ['A4']); // due 17.5 h after as_of
  assert.deepEqual(r.decide_order, ['A2', 'A4', 'A1']);
  assert.equal(r.counts.in_window, 4);
  const r2 = (await callTool('payer.auth_deadlines', { as_of: '2100-01-10 12:00', received_from: '2100-01-01', received_to: '2100-01-10', due_within_hours: 12 }, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: f })).result;
  assert.deepEqual(r2.due_within.map((x) => x.id), []);
  const a4 = r.requests.find((x) => x.id === 'A4'); assert.ok(a4.notes.some((n) => /information requested/.test(n)));
  const a2 = r.requests.find((x) => x.id === 'A2'); assert.ok(a2.notes.some((n) => /decided later/.test(n)) && a2.notes.some((n) => /deemed/.test(n)));
});
test('stateAt without plan rule falls back to stored deadline', () => {
  const s = stateAt({ id: 'X', receivedAt: '2100-01-01T00:00:00Z', deadline: '2100-01-02T00:00:00Z', urgency: 'standard', history: [] }, Date.parse('2100-01-01T12:00:00Z'), null);
  assert.equal(s.deadline, '2100-01-02 00:00'); assert.match(s.deadline_rule, /stored/);
});
test('info_request_pauses option and hospital restart', () => {
  const k = { id: 'P', receivedAt: '2100-01-01T00:00:00Z', urgency: 'standard', history: [{ at: '2100-01-02T00:00:00Z', by: 'rules-engine', what: 'info-requested: x' }, { at: '2100-01-05T00:00:00Z', by: 'hospital', what: '2 documents' }] };
  const pm = { standardMs: 7 * 24 * 3600e3 };
  assert.equal(stateAt(k, Date.parse('2100-01-03T00:00:00Z'), pm).deadline, '2100-01-08 00:00');
  assert.equal(stateAt(k, Date.parse('2100-01-03T00:00:00Z'), pm, { infoPauses: true }).deadline, null);
  assert.equal(stateAt(k, Date.parse('2100-01-06T00:00:00Z'), pm).deadline, '2100-01-12 00:00');
});
