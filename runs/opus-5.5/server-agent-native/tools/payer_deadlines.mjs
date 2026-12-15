// payer.auth_deadlines — read-only: prior-authorization requests received in a window, their plan-type decision
// deadline, and their state AS OF a reference time (open / decided then), sorted by deadline. It never decides,
// pends or changes a request. Insurer role only (the platform enforces it).
import { ToolError } from '../lib/client.mjs';

const H = 3600e3;
const iso = (s) => { if (!s) return null; const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${String(s).replace(' ', 'T')}Z`); if (!Number.isFinite(t)) throw new ToolError(400, `Not a date-time: ${s} (use YYYY-MM-DD HH:MM, UTC)`); return t; };
const fmt = (t) => (t == null ? null : new Date(t).toISOString().slice(0, 16).replace('T', ' '));
const human = (ms) => { const a = Math.abs(ms); const d = Math.floor(a / 864e5); const h = Math.floor((a % 864e5) / H); const m = Math.round((a % H) / 6e4); return `${d ? `${d} d ` : ''}${h} h ${m} min`; };

/** State of one case at time T, using only its own recorded timestamps. */
export function stateAt(k, T, planMs, { infoPauses = false } = {}) {
  const rec = iso(k.receivedAt);
  const decAt = k.decision?.at ? iso(k.decision.at) : null;
  const decided = decAt != null && decAt <= T;
    const ms = planMs?.[k.urgency === 'expedited' ? 'expeditedMs' : 'standardMs'] ?? null;
  const planDeadline = rec != null && ms ? rec + ms : null;
  const stored = k.deadline ? iso(k.deadline) : null;
  // Replay the plan clock up to T: an information request pauses it only if infoPauses (default off); the hospital next submission
  // restarts it with a full new window from that moment (platform rule: deadline = resubmitted + plan time).
  let deadline = planDeadline ?? stored; let paused = false; const clock = [];
  for (const h of [...(k.history || [])].sort((a, b) => iso(a.at) - iso(b.at))) {
    const t = iso(h.at); if (t > T) break;
    if (/^info-requested/.test(String(h.what || ''))) { if (infoPauses) { paused = true; deadline = null; } clock.push(`${fmt(t)} information requested by ${h.by || '?'}${infoPauses ? ' (clock paused: info_request_pauses=true)' : ' (clock NOT paused by default)'}`); }
    else if (/^deadline passed/.test(String(h.what || '')) && iso(h.at) <= Infinity) { clock.push(`${fmt(t)} platform deadline rule fired (${String(h.what).split(': ')[1] || ''})`); }
    else if (h.by === 'hospital' && clock.some((c) => /information requested/.test(c))) { paused = false; deadline = ms ? t + ms : stored; clock.push(`${fmt(t)} restarted (hospital sent information) -> deadline ${fmt(deadline)}`); }
  }
  const notes = [];
  if (paused) notes.push('waiting for information from the hospital at the reference time: with info_request_pauses=true no deadline applies');
  if (clock.length) notes.push(`clock: ${clock.join('; ')}`);
  if (!clock.length && stored != null && planDeadline != null && Math.abs(stored - planDeadline) > 60e3) notes.push(`stored deadline ${fmt(stored)} differs from received + plan rule ${fmt(planDeadline)}`);
  if (decAt != null && !decided) notes.push(`decided later (${fmt(decAt)}: ${k.decision.decision}${k.decision.auto ? ', automatic' : ''}) — open at the reference time`);
  if (k.decision?.reason && /deadline/i.test(k.decision.reason)) notes.push('the decision is a deemed outcome for a missed deadline, not a review');
  return {
    id: k.id, kind: k.kind, patient: k.patientNumber, plan: k.planName || k.plan, plan_type: k.planType, urgency: k.urgency,
    received: fmt(rec), deadline: fmt(deadline), deadline_rule: ms ? `${k.urgency} = ${ms % 864e5 === 0 ? `${ms / 864e5} d` : `${ms / H} h`} from receipt or from the last restart (${k.planType})` : 'no plan rule found; stored deadline used',
    status_now: k.status, decision: k.decision ? { outcome: k.decision.decision, at: fmt(decAt), by: k.decision.by || null, automatic: Boolean(k.decision.auto) } : null,
    open_at_reference: rec != null && rec <= T && !decided,
    ms_to_deadline: deadline != null ? deadline - T : null, notes,
    history: (k.history || []).map((h) => ({ at: fmt(iso(h.at)), by: h.by || null, what: String(h.what || '').slice(0, 160) })),
  };
}

export default [{
  name: 'payer.auth_deadlines',
  description: 'Read-only (insurer roles). Prior-authorization requests received in a window, each with plan type, urgency, the plan-type decision deadline (received + the plan\'s standard/expedited time; the rule is shown), its decision and decision time, and its state AS OF a reference time: decided-then vs open-then (a request decided after the reference time, including deemed denials for missed deadlines, counts as open then). Returns overdue, due within N hours, and all open requests in deadline order. Never decides, pends or edits anything. Note: the platform applies its own missed-deadline rules whenever the insurer side is read, on the caller\'s branch.',
  annotations: { readOnlyHint: true },
  friction: ['F39', 'F40', 'F41', 'F42'],
  inputSchema: { type: 'object', required: ['as_of'], properties: {
    as_of: { type: 'string', description: 'Reference time, "YYYY-MM-DD HH:MM" UTC (or ISO with offset)' },
    received_from: { type: 'string', description: 'Window start (inclusive); default: no lower bound. Date only = 00:00 UTC.' },
    received_to: { type: 'string', description: 'Window end (inclusive); date only = end of that day UTC. Default: as_of.' },
    due_within_hours: { type: 'number', description: 'Default 24' },
    info_request_pauses: { type: 'boolean', description: 'Default false: an information request does NOT stop the deadline (what this platform\'s own deadline rule did with the recorded requests). true = treat the clock as paused until the hospital sends information. A hospital submission after a request always restarts the clock (platform rule).' },
    kinds: { type: 'array', items: { type: 'string' }, description: 'Case kinds, default ["prior-auth","retro"] (the prior-authorization queue)' },
  } },
  example: { as_of: 'YYYY-MM-DD 12:00', received_from: 'YYYY-MM-DD', received_to: 'YYYY-MM-DD', due_within_hours: 24 },
  async run(args, { api }) {
    const T = iso(args.as_of);
    const day = (s, end) => (s && /^\d{4}-\d\d-\d\d$/.test(s) ? iso(`${s} ${end ? '23:59:59' : '00:00'}`) + (end ? 999 : 0) : iso(s));
    const from = args.received_from ? day(args.received_from, false) : -Infinity;
    const to = args.received_to ? day(args.received_to, true) : T;
    const within = Number(args.due_within_hours ?? 24) * H;
    const kinds = args.kinds?.length ? args.kinds : ['prior-auth', 'retro'];
    const meta = await api.get('/api/ins/meta');
    const q = await api.get('/api/ins/payer/queue', { queue: 'prior-auth', all: '1' });
    const rows = (Array.isArray(q) ? q : q.rows || []).filter((r) => kinds.includes(r.kind));
    const out = [];
    for (const r of rows) {
      const rec = iso(r.receivedAt);
      if (!(rec >= from && rec <= to)) continue;
      const k = await api.get(`/api/ins/payer/cases/${r.id}`);
      out.push(stateAt(k, T, meta.planTypes?.[k.planType]?.deadlines, { infoPauses: args.info_request_pauses === true }));
    }
    const open = out.filter((x) => x.open_at_reference).sort((a, b) => (a.ms_to_deadline ?? Infinity) - (b.ms_to_deadline ?? Infinity));
    const label = (x) => ({ id: x.id, deadline: x.deadline, [x.ms_to_deadline < 0 ? 'late_by' : 'time_left']: x.ms_to_deadline == null ? null : human(x.ms_to_deadline) });
    return {
      as_of: fmt(T), window: { received_from: from === -Infinity ? null : fmt(from), received_to: fmt(to) }, kinds,
      counts: { in_window: out.length, open_at_reference: open.length, decided_before_reference: out.length - open.length - out.filter((x) => !x.open_at_reference && iso(x.received) > T).length },
      overdue: open.filter((x) => x.ms_to_deadline != null && x.ms_to_deadline < 0).map(label),
      due_within: open.filter((x) => x.ms_to_deadline != null && x.ms_to_deadline >= 0 && x.ms_to_deadline <= within).map(label),
      decide_order: open.map((x) => x.id),
      no_deadline: open.filter((x) => x.ms_to_deadline == null).map((x) => x.id),
      requests: out.sort((a, b) => String(a.received).localeCompare(String(b.received))),
      rules_source: Object.fromEntries(Object.entries(meta.planTypes || {}).map(([k, v]) => [k, { standard_h: v.deadlines?.standardMs / H, expedited_h: v.deadlines?.expeditedMs / H, on_missed: v.onMissed, source: v.source }])),
      info_request_pauses: args.info_request_pauses === true,
      caveat: 'Deadline = received (or last hospital resubmission) + plan rule. Information requests are listed per request; whether they pause the clock is the info_request_pauses setting. Ordering is by deadline only; it does not judge clinical urgency or merit.',
    };
  },
}];
