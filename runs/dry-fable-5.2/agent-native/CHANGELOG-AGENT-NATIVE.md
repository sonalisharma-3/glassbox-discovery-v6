# Agent-native changelog

All entries are additive. No file under `web/` and no existing server behaviour is changed; the layer is mounted by
one line in `server/index.mjs`. Agent-readable description of every tool: `/agent-native/info` (HTML or JSON) and the
tool `info.describe_tools`.

## Core + `info.describe_tools` (read-only)
- `/agent-native/info`, `/agent-native/info.json`, `/agent-native/run/<tool>` (GET or POST), `/agent-native/mcp`
  (JSON-RPC: initialize, tools/list, tools/call). One registry (`server/agent-native/tools/*.mjs`) feeds all of them.
- Tools read only through the platform's HTTP API on the same server, forwarding the caller's credentials. There is
  no role argument. A branch must be named on every call; tools never default to the main record.
- Every response names the branch, the acting role, the time zone used and the platform requests made.

## `patients.find_patient` (read-only)
- MRN or id -> identity, every encounter with class/dates as stored and its length, overlapping encounters called
  out, record counts by type with first/last clinical date. Removes F19, F14, F13.

## `labs.find_values` (read-only)
- Laboratory results by test (name or code), exact minute or window, optional flag filter; whole record.
- Each row: value, unit, time (zone stated) + raw stored time + `issued`, the result's own reference range, a flag by
  a stated rule (`indeterminate` when no range or no number), specimen type from the linked Specimen, encounters at
  that time, `Observation/<id>` and version.
- Same name / different test is reported as `variants` with a warning; never merged, never chosen silently.
- Empty results say what was searched, suggest similar test names, and give time-zone hints.
- Default time zone is UTC (the GUI prints browser-local time without naming the zone). Removes F1-F3, F5, F6,
  F8-F11, F15-F18.

## `meds.find_administrations` (read-only)
- Charted doses by drug text, exact minute or window: drug label and code as stored, `ordered_as` (the linked
  order's readable drug name, with its MedicationRequest), time, dose, route, status, source record.
- No synonym or brand/generic guessing; distinct labels are listed instead. Non-completed statuses are shown with a
  note, or dropped with `only_given=true`. Removes F4, F2.

## `labs.find_first_after` (read-only)
- "First <test> after <event>": anchor is a time, optionally verified against the administration record of a drug
  (`anchor.verified` true / false / null), or the single administration of a drug.
- Per test code: first result after, last before, the next few, minutes from the anchor, flag and source.
- A name shared by several tests leaves `first_after` null and returns `earliest_any_variant`,
  `earliest_with_reference_range` and `by_variant` instead. Boundary (strictly after / at or after) and an optional
  `within_hours` are explicit. Removes F4, F2, F6, F3.
- `meds.find_administrations` rows now also carry `dose_rounded` (stored doses have single-precision noise).
