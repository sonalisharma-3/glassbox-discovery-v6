# Proposals — task A1-LABS-P01 (laboratory lookups, nurse)

All tools are additive, live under `/agent-native/`, read through the platform's own HTTP API with the caller's
own credentials (so roles, consent and audit apply unchanged), and never write.

## P1 — `labs.find_values` (F1, F2, F3, F5, F6, F8, F9, F10, F11, F16, F17, F18)

Problem: one lab value costs 10–20 GUI actions (paging, per-row preview for the time, a dialog for the range, a
by-hand flag), and same-named tests cannot be told apart.

Options considered
1. A thin wrapper over FHIR `Observation` search. Rejected: search is capped at 2000 rows with no offset (F17),
   has no time or name filter that matches what the screen shows, and returns no flag.
2. A fixed "answer the lab question" tool. Rejected: fits this task only.
3. **Chosen:** a general lab instrument. Reads the whole chart the way the GUI does, then filters by test (name or
   code), exact minute, or window. Every row carries value, unit, time as the GUI shows it plus the raw stored
   time, the result's own reference range, a flag computed by a stated rule, specimen, encounter and the
   `Observation/id` it came from. It reports every distinct code behind a shared name instead of choosing one.

Why: the friction is in finding and reading, not in the data. One instrument serves "value at time", "trend in a
window", "all abnormal results for a test", for any role that may read the chart.
Helps: nurse, physician, pharmacist (renal dosing, drug levels), coder (lab evidence), quality review.
Expected effect: about 13 GUI actions per value become 1 call; same-day mix-ups and by-hand flags go away.
Risk: a computed flag could be read as the lab's own. Mitigation: the output names the rule, the range used and
its source, and returns `indeterminate` (never `normal`) when the range or a numeric value is missing. Stored
interpretation codes are shown beside it and disagreement is called out.

## P2 — `meds.find_administrations` (F4)

Problem: 1500+ administrations, 50 per page, date-only, coded drug names; the anchor time of a "after drug X"
question could not be verified in the GUI.
Options: (1) reuse the MAR screen — it is for the current shift, not history; (2) **chosen:** a filterable
administration finder (drug text, window, exact minute) that returns time, dose, route, status and source record.
Helps: pharmacist, nurse hand-off, adverse-event review, any exposure question.
Risk: drug matching by text can miss a brand/generic synonym. Mitigation: no synonym guessing; the output lists
the distinct drug labels present in the window so the caller sees what was there.

## P3 — `labs.find_first_after` (F2, F4, F6)

Problem: "first X after event Y" needs two tabs and memory.
Options: (1) leave it to the caller to combine P1 and P2; (2) **chosen:** one call that takes an anchor (a time,
or a drug plus approximate time that it verifies against the administration record), then returns the first
result after it **per distinct test code**, the last one before, and the next few after.
Why per code: the tool must not silently decide that "Glucose" means serum glucose (F6); it shows each candidate
and says which have a reference range.
Helps: glucose after insulin/dextrose, potassium after replacement, drug levels, lactate after fluids, troponin
series.
Risk: none to humans. An unverified anchor is reported as `anchor.verified: false`, not hidden.

## P4 — `labs.batch_lookup` (F19)

Problem: the same open-chart sequence repeated for every patient in a question set.
Chosen: one call with a list of lookups (each "at time" or "first after"), across patients, each answered by the
same code path as P1/P3 and each with its own provenance and warnings. One failure does not hide the others.
Helps: audits, quality measures, cohort questions, billing reviews.

## P5 — `timeline.list_events` (F4, F7, F14)

Problem: labs, administrations and encounters are on separate tabs; "View as of" does not give a clinical-time
view.
Chosen: a merged, time-ordered list of events in a clinical-time window (labs, administrations, encounter starts
and ends), filterable by kind and text. This is the general instrument under P3 and the start of an
exposure-to-lab view.
Helps: any "what happened around time T" question for any role; hand-off; utilisation review.

## P6 — `patients.find_patient` (F13, F14, F19)

Chosen: resolve an MRN to the patient, list encounters with class and dates exactly as stored, and count records
by type with the first and last clinical date, so a caller knows how big the chart is and which stay a date falls
in before asking anything else.

## P7 — time-zone transparency (F15), in every tool

The GUI prints times in the browser's zone without naming it. Every tool states the zone it used
(`time_zone.used`, default = the server's zone, which is what a browser on the same machine shows), accepts
`time_zone` to override, and returns the raw stored timestamp next to the formatted one.

## P8 — discoverability: `info.describe_tools`, `/agent-native/info`, MCP endpoint

One registry feeds the Info page, the MCP `tools/list` and the HTTP `run` routes, so they cannot drift.

## Not built (and why)
- Fixing the grid's "undefined" cell (F11), the 14-column limit (F5) or the "Results, last 36 h" counter (F13):
  these are changes to human screens, which Hard rule 1 forbids. They are reported for the maintainers.
- Any write tool: this task needed none.
