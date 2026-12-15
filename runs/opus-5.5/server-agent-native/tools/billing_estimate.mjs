// billing.estimate_cost_share — read-only: a good-faith-style estimate across ALL of a patient's active plans, in
// coordination-of-benefits order, from the coverage card the platform keeps (benefits + accumulators per plan).
// Primary: copay if the service has one, otherwise deductible then coinsurance, capped by the out-of-pocket room.
// Secondary: pays the lesser of the remaining member cost-sharing and (its allowed amount - what the primary paid).
// A Medicaid member is never billed the remainder. Every step is shown. It does not run an eligibility check, save
// an estimate or message anyone: it says how old the accumulators are and returns a plain-language draft only.
import { resolvePatient, mrnOf } from '../lib/record.mjs';
import { ToolError } from '../lib/client.mjs';

const money = (x) => Math.round(x * 100) / 100;

/** Member cost-sharing on one plan for one allowed amount (the platform's stated order). */
export function shareOn(benefits, acc, allowed, service) {
  const b = benefits || {}; const steps = [];
  const oopMax = b.oopMax ?? acc?.oopMax ?? Infinity; const oopSoFar = acc?.outOfPocket ?? 0;
  const room = Math.max(0, oopMax - oopSoFar);
  const cp = service != null ? b.copays?.[service] : undefined;
  let copay = 0; let deductible = 0; let coinsurance = 0;
  if (cp != null) { copay = Math.min(cp, allowed, room); steps.push(`copay for "${service}" = $${cp} -> $${money(copay)}`); }
  else {
    const dedLeft = Math.max(0, (b.deductible ?? acc?.deductible ?? 0) - (acc?.deductibleMet ?? 0));
    deductible = Math.min(dedLeft, allowed, room); steps.push(`no copay for ${service == null ? 'this service (no service key given)' : `"${service}"`}; deductible left $${money(dedLeft)} -> $${money(deductible)}`);
    coinsurance = Math.min(money((allowed - deductible) * (b.coinsurance || 0)), Math.max(0, room - deductible)); steps.push(`coinsurance ${(b.coinsurance || 0) * 100}% of $${money(allowed - deductible)} -> $${money(coinsurance)}`);
  }
  if (room !== Infinity) steps.push(`out-of-pocket room $${money(room)} (max $${oopMax}, so far $${oopSoFar})`);
  const member = money(copay + deductible + coinsurance);
  return { copay: money(copay), deductible: money(deductible), coinsurance: money(coinsurance), member_cost_sharing: member, plan_pays: money(allowed - member), steps };
}

export function coordinate(cards, allowed, secondaryAllowed, service) {
  const [p1, p2] = cards;
  const first = shareOn(p1.benefits, p1.accumulators, allowed, service);
  const out = { primary: { plan: p1.planName, type: p1.type, allowed, ...first }, secondary: null, patient_owes: first.member_cost_sharing, notes: [] };
  if (!p2) return out;
  if (secondaryAllowed == null) { out.notes.push(`a secondary plan (${p2.planName}) is active but no secondary allowed amount was given: secondary not estimated, patient amount is the primary cost-sharing`); return out; }
  const pays = money(Math.max(0, Math.min(first.member_cost_sharing, secondaryAllowed - first.plan_pays)));
  const remainder = money(first.member_cost_sharing - pays);
  const medicaid = /medicaid/i.test(`${p2.type} ${p2.planName}`);
  out.secondary = { plan: p2.planName, type: p2.type, allowed: secondaryAllowed, pays, rule: `lesser of remaining member cost-sharing $${first.member_cost_sharing} and (secondary allowed $${secondaryAllowed} - primary paid $${first.plan_pays} = $${money(secondaryAllowed - first.plan_pays)})`, remainder_after_secondary: remainder };
  out.patient_owes = medicaid ? 0 : remainder;
  if (medicaid && remainder > 0) out.notes.push(`Medicaid secondary: the member is not billed the remaining $${remainder}`);
  return out;
}

export default [{
  name: 'billing.estimate_cost_share',
  description: 'Estimate what each active plan pays and what the patient owes for one service, across primary AND secondary coverage in coordination-of-benefits order, from the platform coverage card (benefits, accumulators, payer-of-last-resort order). Shows every step (copay vs deductible then coinsurance, out-of-pocket cap, secondary lesser-of rule, Medicaid no-balance-billing), the copay service keys the plan has, when the accumulators were recorded, and a plain-language draft message (not sent). Read-only: it does not run eligibility, save an estimate to the portal, or message the patient.',
  annotations: { readOnlyHint: true },
  friction: ['F62', 'F63', 'F64', 'F65', 'F66'],
  inputSchema: {
    type: 'object', required: ['patient', 'allowed'],
    properties: {
      patient: { type: 'string', description: 'MRN or Patient id' },
      allowed: { type: 'number', description: 'Allowed amount under the primary plan (dollars)' },
      secondary_allowed: { type: 'number', description: 'Allowed amount under the secondary plan. Default: none -> the secondary is listed but not estimated (said so).' },
      service: { type: 'string', description: 'Copay key of the service in the plan benefits (e.g. "office-visit", "emergency"). Default: none -> no copay; deductible then coinsurance. The plan\'s copay keys are returned.' },
      service_code: { type: 'string', description: 'CPT/HCPCS code, for the record only, e.g. "CPT-CODE"' },
      date: { type: 'string', description: 'Service date YYYY-MM-DD for which coverage is active. Default: today.' },
    },
  },
  example: { patient: 'MRN-0001', allowed: 100, secondary_allowed: 50, service_code: 'CPT-CODE' },
  async run(args, { api }) {
    if (typeof args.allowed !== 'number' || !(args.allowed >= 0)) throw new ToolError(400, 'allowed (number of dollars) is required');
    const p = await resolvePatient(api, args.patient);
    const c = await api.get(`/api/ins/coverage/${p.id}`, args.date ? { date: args.date } : {});
    const cards = (c.card?.coverage || []).filter((x) => x.type !== 'self-pay').sort((a, b) => (a.order === 'primary' ? 0 : 1) - (b.order === 'primary' ? 0 : 1));
    let order = null; try { order = await api.get(`/api/ins/coverage/${p.id}/order`); } catch { /* optional */ }
    if (!cards.length) return { patient: { mrn: mrnOf(p), id: p.id }, self_pay: true, note: 'No active coverage on file for this date: self-pay. A good faith estimate of the full charge is owed.' };
    const r = coordinate(cards, args.allowed, args.secondary_allowed ?? null, args.service ?? null);
    const copayKeys = Object.fromEntries(cards.map((k) => [k.planName, Object.keys(k.benefits?.copays || {})]));
    const draft = `We checked your insurance for this service. Your main plan (${r.primary.plan}) will pay $${r.primary.plan_pays.toFixed(2)}.${r.secondary ? ` Your second plan (${r.secondary.plan}) will pay $${r.secondary.pays.toFixed(2)}.` : ''} You will owe about $${r.patient_owes.toFixed(2)}.${r.primary.deductible > 0 ? ` Part of this is your yearly deductible.` : ''} This is an estimate, not a bill.`;
    return {
      patient: { mrn: mrnOf(p), id: p.id }, service_code: args.service_code || null,
      coordination_order: order ? { primary: order.primary, secondary: order.secondary || null, rule: order.rule || null } : null,
      ...r,
      plan_copay_keys: copayKeys,
      accumulators_used: cards.map((k) => ({ plan: k.planName, ...k.accumulators, recorded: k._recordedAt || null })),
      draft_message: draft,
      caveats: [
        'Accumulators are the platform\'s stored values (time shown). An eligibility check (271) gives the insurer\'s current remaining amounts; if they differ, use the 271.',
        args.service == null ? `No service key given: copays were not applied. Plan copay keys: ${JSON.stringify(copayKeys)}.` : null,
        'Read-only: nothing is saved or sent.',
      ].filter(Boolean),
    };
  },
}];
