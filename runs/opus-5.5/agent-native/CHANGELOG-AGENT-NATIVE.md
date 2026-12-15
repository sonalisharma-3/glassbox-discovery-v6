# Agent-native changelog

Entry point for agents: `GET /agent-native/info` (HTML; `?format=json`), MCP at `POST /agent-native/mcp?_branch=<branch>`, tool calls at `POST /agent-native/tools/<name>?_branch=<branch>`. All tools act as the caller's role through the platform API.

## 1 - A1-LABS-P01
- Framework: `server/agent-native/` (router, MCP JSON-RPC, Info page, `agent.info` tool), mounted by one line in `server/index.mjs`. Branch required on every call; identity headers forwarded; no role parameter.
- `patient.resolve` (read-only): MRN -> Patient id, demographics, encounters, coverage, record offset. Friction F6.
- `labs.find_values` (read-only): all lab results for an analyte with range, computed flag, specimen, provenance; modes at / window / first-after time or medication administration. Friction F1, F2, F5, F7.
- `meds.find_administrations` (read-only): MAR + ICU administrations by name/route/window, names resolved from orders. Friction F7.
- Time zone: default display zone UTC = what the GUI shows; `tz:"record"` for the record's own clock.

## labs.fluid_criteria (read-only) — task family A2-FLUIDS
- Every pleural / ascitic sample for 1+ patients; closest serum draw within `window_hours` (24); Light's criteria (protein ratio, LDH ratio, fluid LDH > 2/3 ULN from the paired serum LDH reference range) and SAAG (threshold 1.1, overridable).
- Default `require_both_ratios: true` (else cannot-determine, partial criteria shown); set false to classify on any computable criterion.
- Censored results ("LESS THAN 1.0", "<0.01") parsed as bounds; SAAG reported with `saag_bound`.
- Friction: F8, F9, F10, F11.

## conditions.find (read-only) — coded diagnoses
- Conditions with code system + code (the GUI problem list hides codes), category, status, encounter; code filter (prefix, "X.x", exact with dot; dots ignored) and explicit "no matching condition among N".
- Friction: F15.

## scores.compute (read-only) — ckd | kdigo_aki | child_pugh
- Every input shown with time and source id, rule string, missing list, notes.
- Encounter model: admission = top of the Encounter.partOf chain (ED / ICU segments are children). KDIGO defaults to the admission containing the first administration of `anchor_medication` (`encounter_level:"segment"` for the linked segment); Child-Pugh defaults to the most recent admission.
- Friction: F15–F20.

## meds.exposure_window (read-only) — task family C7
- Drugs administered (MAR + ICU input; not orders) in a window: first time, count, source record, matched_by (name / formulary-code prefix), route filter "name (IV)", duplicate ICU+MAR documentation and boundary notes, unmapped coded records listed.
- `drugMatcher` now used by scores.compute (KDIGO anchor) and labs.find_values (anchor_medication), so coded MAR rows (e.g. ABCD5I-style codes) count as the drug.
- Friction: F21, F22, F23, F13.

## imaging.list_studies (read-only) — task family C3/C4/C1/C2/A3 (imaging)
- Per patient: every imaging study (date, modality, accession, worklist state unread/draft/read), primary report (status, issued, signer identity, `looks_like_software`, `role_hint` inferred only from the identity string, critical flag, technique/findings/impression excerpts), addenda, saved measurements (kind, value, mean HU/SD, image, author, time).
- Flags: unread; unsigned draft; software-looking signer; non-radiologist signer hint; signed with no signer recorded; draft with critical flag pre-set; unlabeled measurements.
- Never opens a reading lock, drafts, signs or amends. Defaults: all modalities (`modality` filter), measurements on, 400-char excerpts (`text_chars`).
- Friction: F24, F25, F26, F27, F30.

## imaging.save_annotation (WRITE, dry run default) — C4 key images
- Arrow (key-image note) or length (points x stated pixel spacing, or caller's mm; source written into the note) on one image, through `/api/pacs/studies/<id>/annotations` (the viewer's own path, preliminary measurement).
- Dry run default; echo patient MRN/id, study, series, "image N of M"; commit needs dry_run:false + confirm:true; refuses main; study must belong to the patient. No pixel reading, detection or report changes.
- Friction: F26, F31, F33.

## pathology.slide_measurements (read-only) — C5 slides
- Whole-slide images per patient (loose and in cases): size, µm/px, levels; every saved annotation with author, time, method/params, parent, stored value and area recomputed from the outline; fragment summary (top-level closed shapes > min_area_mm2 = 0.5, optional classes, ordered top to bottom, total), excluded and nested shapes listed; notes on authors, stored-vs-recomputed mismatch, no annotations or calibration.
- No detection or segmentation; measures existing shapes only.
- Friction: F35, F36, F37, F38.

## payer.auth_deadlines (read-only, insurer) — A6 deadlines
- Prior-auth (and retro) requests received in a window; deadline = received (or last hospital resubmission) + plan-type standard/expedited time (rules with CFR source returned); state AS OF a reference time (a later decision, including deemed denials, counts as open then); overdue, due within N h (24), decide order, per-request clock events and decision provenance.
- `info_request_pauses` (default false) makes the ambiguous pause rule explicit. Never decides or pends.
- Friction: F39, F40, F41, F42, F43.

## payer.policy_check (read-only)
- For a patient and a service code, returns:
  - the plan, whether authorization is needed, and the coverage policy (id, version, source);
  - per-criterion chart evidence as of a reference date: value, unit, date and Observation id. Windows come from the criterion text; later results are excluded and counted.
- "Answer" criteria are returned as needs_person with related evidence:
  - transferrin saturation from iron/TIBC on the same draw, with its inputs;
  - hypertension codes and a blood-pressure summary (count, min/max, and readings at or above overridable thresholds).
- Also lists the attachable signed notes, with a warning when there are none.
- Never answers, submits, attaches or decides. Friction: F45–F50, F54 (M1).

## payer.appeal_brief (read-only) — M2 appeals
- For one denied authorization, returns:
  - the denial: insurer note, unmet criteria, decided at;
  - the plan type's appeal levels and filing window, with due date and days left (from /api/ins/meta);
  - appeals already on file and letters (signed or draft);
  - for admissions, the ED → admission chain: ED arrival, disposition, admit source, location names (not raw ids), admission time, with both the GUI-zone and record wall-clock times;
  - the reference federal emergency-services rule for the plan type, labelled "verify".
- Never drafts, signs or files. Friction: F55–F58.

## billing.estimate_cost_share (read-only) — M3 estimates
- Estimates the primary and secondary payments and the patient amount from the platform coverage card (benefits, accumulators, coordination-of-benefits order).
- Shows every step: copay vs deductible then coinsurance, out-of-pocket cap, secondary lesser-of rule, Medicaid no-balance-billing.
- Also returns the plan copay keys, when the accumulators were recorded, and a plain-language draft message.
- Never runs eligibility, saves an estimate or sends a message. Friction: F62–F66.

## payer.policy_check — not_documented and labs_to_order (M7)
- Adds Cockcroft-Gault creatinine clearance, computed from chart inputs. Missing inputs are listed by name; weight, age and sex are never guessed.
- Adds coded-condition searches for liver/cirrhosis and bleeding criteria. "No coded condition" is reported as not documented, not as absent.
- Adds a `not_documented` list and a `labs_to_order` list (lab criteria with no data, plus creatinine for CrCl).
- The window can now be phrased "from/in the last N days". Still read-only; it orders nothing. Friction: F69, F70.

## orders.search_catalogue (read-only)
- Looks up problems (ICD-10-CM) and orderables (labs, panels, imaging, pathology, procedures) in GET /api/catalog, the source of the EHR's coded pickers.
- Returns the exact label the picker accepts (`type_exactly`). If an item is missing, it says so plainly ("the coded picker will reject it") and lists the nearest entries with the reason they are near.
- Code queries match exactly, or by prefix with "X00.x". Word queries match whole words or word prefixes.
- Default `kind` "any" is stated in the output.
- Friction: F71, F78.

## research.prescreen_cohort (read-only)
- Rule-based pre-screen of an MRN list or range against criteria the caller supplies. There are no default criteria; it errors if none are given.
- Anchor: each ED arrival (start of an EMER/ER/ED encounter). Window `window_hours`, default 24, stated.
- **Criteria:**
  - medication administered, by name terms or class "antibacterial" (stem list printed), with an optional route;
  - lab or vital value with an operator and threshold, by codes or names; BP panel components are expanded;
  - exclusion diagnosis codes (exact with a dot; "X00.x" for a prefix).
- **Per criterion:** met, not met (values present but outside the threshold), or not documented. Gives qualifying values, times and record ids. Lists the names seen in the window when nothing matched.
- **Route basis:** the recorded route; else ICU input (infusion) records are taken as IV; else the product name. Candidates that depend on the ICU inference are listed separately.
- **Output:** candidates, exclusions, near-misses with failed criteria and detail, patients with no ED visit, patients not found.
- Sends and records nothing.
- Friction: F79–F82.

## conditions.find_across_patients (read-only)
- Diagnosis-code search over an MRN list or range.
- Labelled groups of code specs: prefix by default or with "x"; exact with a dot; optional "ICD-9:"/"ICD-10:" pin.
- Per case: matching Condition records (code, system, name, status, dates, ids), plus draft case-summary text titled by `draft_title` (default "Case report (draft)"). The draft is never filed.
- Defaults are stated (`include_inactive` true). It errors if no groups are given. A caveat warns about unpinned V–Z specs.
- Friction: F83, F84, F86.

## coding.diagnoses_by_encounter (read-only)
- Diagnoses grouped by encounter for encounters starting in `year`, or `from`/`to` (record wall clock; the period is stated).
- Optional class filter. Code system kept (ICD-9 vs ICD-10) with dotted forms; distinct codes with the encounters behind each; in-period diagnoses with no encounter link.
- **Roll-up:**
  - default `map: "platform"` = ConceptMap/$translate ICD-10-CM→CMS-HCC, with an optional `model` filter;
  - or `mapping_table` from the caller.
  - When nothing is loaded it says so, and the codes go to `no_mapping` (unknown). ICD-9 codes are never crosswalked.
- Friction: F87, F88, F89.

## imaging.report_timeline (read-only)
- Oldest-first ledger of a patient's studies (optional modality/body-part filter).
- Report state: signed / draft / retracted (entered-in-error) / none.
- Mentions of a stated, overridable vocabulary (findings and devices) as mentioned or negated, with the quoted sentence.
- Pre- and post-term negation cues; "no change in X" is kept as mentioned.
- newly_mentioned / no_longer_mentioned / still_mentioned versus the previous signed report. Retracted text is shown separately and never compared.
- Lists studies needing a read.
- Text only, no image interpretation.
- Friction: F90–F92.

## imaging.report_flags (read-only)
- Per study for a list of patients (modality/body-part filters): accession, date, report state, the report's critical flag, quoted action/communication phrases, quoted normal phrases, finding and device mentions.
- A PROPOSED bucket from a stated, overridable rule: critical flag > action phrase > normal phrase with no finding > any finding > unclear.
- Retracted, draft and unreported studies are "not triageable".
- Friction: F93–F95.

## imaging.film_context (read-only)
- Per imaging study of one patient: exact acquisition time and accession, report state, and what a SIGNED report says about stated findings (default pulmonary_edema, pleural_effusion; quoted, mentioned/negated). Unsigned studies say "not read".
- Chart context anchored to that time: matching medication administrations in a stated window before it (default 24 h; default terms furosemide, bumetanide, torsemide; optional exact pharmacy codes), summed per unit and route, with unknown route kept apart and an optional route filter that reports how many rows it left out.
- Last result per distinct lab name at or before the study (default creatinine, NT-proBNP, BNP), with id, time and hours before.
- Not-done, stopped and entered-in-error administrations are excluded. No image interpretation.
- Friction: F96–F99.
