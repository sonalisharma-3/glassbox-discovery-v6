// Time handling shared by every agent-native tool.
// The human GUI prints times in the browser's local zone and does not name it. These helpers do the same
// arithmetic but always say which zone was used, and keep the raw stored timestamp beside the formatted one.

export const serverZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

const HAS_OFFSET = /(Z|[+-]\d{2}:?\d{2})$/i;
const pad = (n) => String(n).padStart(2, '0');

/** Describe the zone choice so a tool can echo it in its output. */
export function zoneChoice(requested) {
  const used = requested || 'UTC';
  try { new Intl.DateTimeFormat('en-CA', { timeZone: used }); } catch { throw Object.assign(new Error(`Unknown time_zone "${requested}". Use an IANA name such as "UTC" or "America/New_York".`), { status: 400 }); }
  return {
    used,
    why: requested ? 'time_zone argument' : 'default UTC: fixed and the same on every machine. The GUI prints times in the zone of the browser that draws it and does not name that zone, so a GUI time equals this time only when that browser runs in UTC.',
    alternatives: `pass time_zone (IANA name) to read your input times and print results in another zone, for example the zone of the browser you read a time from. The platform server's own zone is ${serverZone()}. Stored timestamps carry their own offset, which can differ from both; they are always returned unchanged as time_raw.`,
  };
}

/**
 * When an input clock time matched nothing in the zone used, say whether it would match in another plausible zone
 * (the server's zone, or the offset the records were stored with). A hint only: the tool never switches zone by itself.
 */
export function zoneHints(text, zoneUsed, rows, isMatch) {
  if (!text || HAS_OFFSET.test(String(text).trim())) return [];
  const cands = new Map();
  if (zoneUsed !== 'UTC') cands.set('UTC', wallToMs(text, 'UTC'));
  if (serverZone() !== zoneUsed) cands.set(serverZone(), wallToMs(text, serverZone()));
  const offsets = new Set();
  for (const r of rows) { const m = /([+-]\d{2}:\d{2})$/.exec(String(r.time_raw || '')); if (m) offsets.add(m[1]); if (offsets.size > 4) break; }
  const w = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/.exec(String(text).trim());
  if (w) for (const off of offsets) { const ms = Date.parse(`${w[1]}T${w[2] || '00:00'}:00${off}`); if (!Number.isNaN(ms)) cands.set(`the stored offset ${off}`, ms); }
  const used = wallToMs(text, zoneUsed);
  const out = [];
  for (const [zone, ms] of cands) { if (ms == null || ms === used) continue; const n = rows.filter((r) => isMatch(r, ms)).length; if (n) out.push({ zone, matches: n, note: `"${text}" read in ${zone} matches ${n} record(s). If your time came from a screen or source in that zone, call again with time_zone${zone.startsWith('the stored') ? ' set to a zone with that offset (or give the time as ISO with the offset)' : `="${zone}"`}.` }); }
  return out;
}

function partsIn(ms, zone) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const out = {};
  for (const p of f.formatToParts(new Date(ms))) if (p.type !== 'literal') out[p.type] = Number(p.value);
  return out;
}

/** Epoch milliseconds of a stored timestamp, or null. A timestamp without an offset is read as wall-clock time in `zone`. */
export function toMs(raw, zone) {
  if (raw == null || raw === '') return null;
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return wallToMs(`${s} 00:00`, zone);
  if (HAS_OFFSET.test(s)) { const ms = Date.parse(s); return Number.isNaN(ms) ? null : ms; }
  return wallToMs(s, zone);
}

/** "YYYY-MM-DD HH:MM[:SS]" (or with a T) as wall-clock time in `zone` -> epoch ms, or null. */
export function wallToMs(text, zone) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(String(text).trim());
  if (!m) return null;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  let ms = guess;
  for (let i = 0; i < 3; i += 1) {
    const p = partsIn(ms, zone);
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const diff = guess - shown;
    if (!diff) break;
    ms += diff;
  }
  return ms;
}

/** A caller-supplied time (wall-clock in `zone`, or ISO with an offset) -> epoch ms. Throws a 400 on nonsense. */
export function parseInputTime(text, zone, label = 'time') {
  if (text == null || text === '') return null;
  const s = String(text).trim();
  const ms = HAS_OFFSET.test(s) ? Date.parse(s) : wallToMs(s, zone);
  if (ms == null || Number.isNaN(ms)) throw Object.assign(new Error(`Cannot read ${label} "${text}". Use "YYYY-MM-DD HH:MM" (wall-clock in the stated time zone) or an ISO timestamp with an offset.`), { status: 400 });
  return ms;
}

/** Whether the caller gave a date with no time of day. */
export const isDateOnly = (text) => /^\d{4}-\d{2}-\d{2}$/.test(String(text || '').trim());

/** Format epoch ms the way the GUI does ("YYYY-MM-DD HH:MM"), in `zone`. */
export function fmt(ms, zone) {
  if (ms == null) return null;
  const p = partsIn(ms, zone);
  return `${String(p.year).padStart(4, '0')}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
}

/** Same minute on the clock (the GUI shows minutes, not seconds). */
export const sameMinute = (a, b) => a != null && b != null && Math.floor(a / 60000) === Math.floor(b / 60000);
