import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../../server/agent-native/index.mjs';
import { edChain } from '../../server/agent-native/tools/payer_appeal.mjs';
import { ctxHeaders, baseChart, fakeFetch, PID } from './helpers.mjs';

const D = 864e5;
const enc = (id, code, start, end, extra = {}) => ({ resourceType: 'Encounter', id, status: 'finished', class: { code }, period: { start, end }, subject: { reference: `Patient/${PID}` }, ...extra });
const ED = enc('ed1', 'EMER', '2100-05-11T11:29:00-04:00', '2100-05-11T14:49:00-04:00', { hospitalization: { dischargeDisposition: { coding: [{ code: 'ADMITTED' }] }, admitSource: { coding: [{ code: 'AMBULANCE' }] } }, location: [{ location: { reference: 'Location/L1' }, period: { start: '2100-05-11T11:29:00-04:00', end: '2100-05-11T14:49:00-04:00' } }] });
const ADM = enc('adm1', 'ACUTE', '2100-05-11T14:49:00-04:00', '2100-05-20T10:00:00-04:00', { location: [{ location: { reference: 'Location/L2' }, period: { start: '2100-05-11T14:49:00-04:00', end: '2100-05-20T10:00:00-04:00' } }] });
const LOCS = [{ resourceType: 'Location', id: 'L1', name: 'Emergency Department' }, { resourceType: 'Location', id: 'L2', name: 'Ward A' }];

test('edChain: ED arrival, disposition, admission, both clocks; no ED -> not documented', () => {
  const r = edChain([ED, ADM], '2100-05-11', (x) => x);
  assert.equal(r.ed_arrival.record_local, '2100-05-11 11:29'); assert.equal(r.ed_arrival.utc, '2100-05-11T15:29:00Z');
  assert.equal(r.admitted.record_local, '2100-05-11 14:49'); assert.equal(r.ed_disposition, 'ADMITTED'); assert.equal(r.hours_ed_to_admission, 3.3);
  const r2 = edChain([ADM], '2100-05-11'); assert.equal(r2.ed_arrival, null); assert.match(r2.notes[0], /ED arrival not documented/);
  const r3 = edChain([ED], '2100-05-11'); assert.equal(r3.admitted, null);
});

const AUTH = { id: 'AU-NUMBER', patient: PID, patientNumber: 'Patient MRN-0001', status: 'denied', kind: 'retro', services: [{ code: 'INPT-ADMIT' }], serviceDate: '2100-05-11', setting: '21', planName: 'Plan X (Medicare Advantage)', decidedAt: '2026-01-01T00:00:00Z', decisionNote: 'No precertification was obtained before the inpatient admission.', unmet: [{ id: 'precert', text: 'Precertification obtained before an elective admission' }], letters: [{ id: 'L', kind: 'appeal-letter', from: 'hospital', at: '2026-01-05T00:00:00Z', text: 'x', signedBy: 'physician' }] };
const META = { planTypes: { 'medicare-advantage': { label: 'Medicare Advantage', deadlines: { appealFileMs: 65 * D, appealPreMs: 30 * D }, appeals: ['reconsideration', 'independent-review-entity'], source: 'src' } } };

test('appeal_brief: window, letters, ED chain with location names, reference rule labelled, no writes', async () => {
  const writes = [];
  const base = fakeFetch(baseChart([ED, ADM, ...LOCS]), { writes });
  const f = async (url, init = {}) => { const u = new URL(url); const ok = (b) => ({ ok: true, status: 200, text: async () => JSON.stringify(b) });
    if (u.pathname === '/api/ins/auth/AU-NUMBER') return ok(AUTH); if (u.pathname === '/api/ins/meta') return ok(META); if (u.pathname === '/api/ins/appeals') return ok([]);
    return base(url, init); };
  const r = (await callTool('payer.appeal_brief', { auth_id: 'AU-NUMBER', as_of: '2026-01-15T00:00:00Z' }, { headers: ctxHeaders, branch: 'b', base: 'http://x', fetchImpl: f })).result;
  assert.equal(r.appeal_window.file_within_days, 65); assert.equal(r.appeal_window.days_left, 51); assert.equal(r.appeal_window.due.slice(0, 10), '2026-03-07');
  assert.equal(r.emergency_department.ed_locations[0].location, 'Emergency Department');
  assert.equal(r.emergency_department.admission_locations[0].location, 'Ward A');
  assert.match(r.emergency_rule_reference.status, /verify/);
  assert.deepEqual(r.checks, { denial_is_for_missing_precert: true, denial_says_elective: true, ed_arrival_documented: true, appeal_already_open: false, signed_appeal_letter_on_file: true });
  assert.equal(writes.length, 0);
});
