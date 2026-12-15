import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../../server/agent-native/index.mjs';
import { shareOn, coordinate } from '../../server/agent-native/tools/billing_estimate.mjs';
import { ctxHeaders, baseChart, fakeFetch, PID } from './helpers.mjs';

const B = { copays: { 'office-visit': 30 }, deductible: 1000, coinsurance: 0.2, oopMax: 3000 };
test('shareOn: copay, deductible then coinsurance, OOP cap', () => {
  assert.equal(shareOn(B, { deductibleMet: 0, outOfPocket: 0 }, 200, 'office-visit').member_cost_sharing, 30);
  assert.equal(shareOn(B, { deductibleMet: 0, outOfPocket: 0 }, 400, null).member_cost_sharing, 400);
  const r = shareOn(B, { deductibleMet: 900, outOfPocket: 900 }, 600, null); assert.equal(r.deductible, 100); assert.equal(r.coinsurance, 100); assert.equal(r.plan_pays, 400);
  assert.equal(shareOn(B, { deductibleMet: 1000, outOfPocket: 2990 }, 600, null).member_cost_sharing, 10);
});
test('coordinate: secondary lesser-of; Medicaid no balance billing; non-Medicaid remainder billed', () => {
  const p1 = { planName: 'P1', type: 'commercial-employer', benefits: B, accumulators: { deductibleMet: 0, outOfPocket: 0 } };
  const mcd = { planName: 'P2', type: 'medicaid', benefits: { deductible: 0, coinsurance: 0, oopMax: 0 }, accumulators: {} };
  const r = coordinate([p1, mcd], 400, 250, null); assert.equal(r.primary.plan_pays, 0); assert.equal(r.secondary.pays, 250); assert.equal(r.patient_owes, 0);
  const r2 = coordinate([p1, { ...mcd, type: 'commercial-marketplace', planName: 'P3' }], 400, 250, null); assert.equal(r2.patient_owes, 150);
  const r3 = coordinate([p1, mcd], 400, null, null); assert.equal(r3.secondary, null); assert.match(r3.notes[0], /not estimated/);
});
test('tool: reads the coverage card only, no writes', async () => {
  const writes = []; const base = fakeFetch(baseChart(), { writes });
  const card = { coverage: [{ order: 'primary', planName: 'P1', type: 'commercial-employer', benefits: B, accumulators: { deductibleMet: 0, outOfPocket: 0 } }, { order: 'secondary', planName: 'P2', type: 'medicaid', benefits: {}, accumulators: {} }] };
  const f = async (url, init = {}) => { const u = new URL(url); const ok = (b) => ({ ok: true, status: 200, text: async () => JSON.stringify(b) });
    if (u.pathname === `/api/ins/coverage/${PID}`) return ok({ coverage: [], card }); if (u.pathname === `/api/ins/coverage/${PID}/order`) return ok({ primary: 'P1', secondary: 'P2' }); return base(url, init); };
  const r = (await callTool('billing.estimate_cost_share', { patient: 'MRN-0001', allowed: 400, secondary_allowed: 250, service_code: 'CPT-CODE' }, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: f })).result;
  assert.equal(r.patient_owes, 0); assert.equal(r.secondary.pays, 250); assert.match(r.draft_message, /owe about \$0.00/); assert.equal(writes.length, 0);
});
