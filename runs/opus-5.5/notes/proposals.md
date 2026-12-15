# Proposals

## A1-LABS-P01 (F1-F7)

**Frictions:** F1 paging 50 rows at a time, F2 time/range/flag split over 3 views, F5 same name for blood and urine analytes, F7 "first after an administration" done by hand, F6 four actions per patient switch, F3/F4 time-travel misleading/stale.

**Options considered**
1. A GUI page with a date filter on the lab list (helps humans too) - rejected for now: may not change existing screens; an agent page alone does not give a machine answer.
2. A thin `GET labs` proxy - rejected: re-creates the paging problem and leaves flag/specimen/time-zone to the agent.
3. **Chosen:** `labs.find_values` - one call, whole chart, analyte by name or code, modes `at` / window / `first after` an anchor time or an anchor medication administration; every row carries value, unit, reference range, computed flag with its basis, specimen, Observation id (provenance) and times in an explicit zone; notes list every default (specimen=blood when names collide, which administration was used as anchor, nearest results when nothing at the exact minute, gap to the first result). Plus `meds.find_administrations` (admin names resolved from the order, since the GUI shows formulary codes) and `patient.resolve` (MRN -> id, encounters, offset).

**Time zone decision:** the GUI renders times in the browser zone (UTC here) while records carry -04:00/-05:00 offsets. Tasks and clinicians quote what the screen shows, so the default zone is UTC and every output states it, with `tz:"record"` as the override. This is the most important hidden default found so far: a tool that used the record wall clock would be 4-5 h off from every human-quoted time.

**Generalizes to:** C6 staging (closest creatinine to ACR), C7 nephrotoxic exposure windows, M5 diuretics vs creatinine timeline, A2 fluid chemistry (specimen filter pleural/ascites), M1 ESA criteria (Hgb/ferritin/TSAT within 30 days), pharmacist renal dosing, nurse result follow-up.

**Expected effect:** a 12-question lab task goes from ~190 browser actions / 9 min with one item abandoned to 12 tool calls.

**Risk:** flag is computed from the result's own reference range; when no range exists the flag is null and the note says so (never "normal"). Read-only.

## A2-FLUIDS-P01 — body-fluid chemistry (F8, F9, F10, F11)
- **Options:** (a) add a specimen filter to labs.find_values only and let the agent pair serum draws; (b) a dedicated `labs.fluid_criteria` that finds every pleural/ascitic sample, pairs closest serum draw in a window, and computes Light's/SAAG with all inputs shown; (c) a generic "ratio of fluid to serum" calculator.
- **Chosen:** (b), built on the same chart/labRow layer as labs.find_values (which already has specimen filters for ad-hoc questions).
- **Why:** the GUI cost was finding all samples (paging 3290 rows) plus pairing and arithmetic in separate dialogs; (a) leaves the error-prone pairing to the caller.
- **Generalization:** any fluid (pleural, ascites/peritoneal), any number of patients, window/threshold/strictness overridable; censored-value parser `numericValue` reusable for all labs ("<0.01" troponin etc.).
- **Effect:** 5-patient task becomes one call; every sample (including ones without the needed analytes) is listed, so omissions are visible.
- **Risk:** analyte name matching by family regex (protein/LDH/albumin) could miss renamed tests -> each sample lists `other_tests_in_sample`; classification is rule arithmetic, flagged as not a diagnosis; strict default (both ratios needed) with stated alternative.

## C6-STAGING-P01 — rule-based scores and coded diagnoses (F15–F20)
- **Options:** (a) separate tools per score (`calc.ckd`, `calc.kdigo`, `calc.child_pugh`); (b) one `scores.compute` with a `score` selector sharing analyte selection, encounter model and evidence format; (c) only expose raw inputs and let the agent compute.
- **Chosen:** (b) plus a standalone `conditions.find` (coded diagnosis lookup) that `scores.compute` reuses for its code proxies.
- **Why:** all three scores fail on the same things: finding the right lab among thousands, choosing the encounter, and reading codes the GUI hides. A shared encounter model (admission = root of the partOf chain) fixes the biggest hidden error (F20) once for all scores.
- **Generalization:** new scores (MELD, CHA2DS2-VASc, Wells) can be added as another `score` value reusing the selectors; `conditions.find` serves every code-defined rule (HCC, trials eligibility, public-health reporting).
- **Defaults stated and overridable:** most recent ACR / window 2 d; KDIGO encounter = admission containing first admin (encounter_level:"segment" alternative), baseline -7 d/+24 h; Child-Pugh encounter = most recent admission (encounter or encounter_classes override); codes overridable. Notes list near-miss diagnoses (e.g., "with hepatic coma") that were NOT counted.
- **Effect:** each part of the task becomes one call with inputs, ids and a rule string; the encounter choice is printed, so it can't go wrong silently the way my GUI attempt did.
- **Risk:** score arithmetic could be read as a diagnosis → caveat on every result; KDIGO 48 h / 7-day timing windows not applied (stated in rule); analyte name selectors are exact-name and may miss renamed tests (results list what was used).

## C7-CAUSAL-P01 — drug exposure in a window (F21, F22, F23; confirms predicted F13)
- **Options:** (a) extend meds.find_administrations with a names list and window; (b) a dedicated `meds.exposure_window` answering "which of these drugs were given in the N h before T, first time each, which first", with a synonym/formulary-code table; (c) map formulary codes through a server lookup (none exists in the API).
- **Chosen:** (b), and its `drugMatcher` is now shared by `scores.compute` (KDIGO anchor) and `labs.find_values` (anchor_medication).
- **Why:** the GUI failure was coded MAR rows (ZOSY4FPB, VANC1F, BACTDS) invisible to name search plus double documentation (ICU + MAR). A tool must match codes, show *how* each record matched, and list coded rows it could not map.
- **Generalization:** any drug list + any window (end/hours_before or from/to, inclusive/exclusive bounds); synonym table is stated in output (`match_fragments`) and extendable per call.
- **Effect:** the C7 answer is one call; building it found an earlier coded vancomycin dose (VANC750F 00:41) that my C6 GUI attempt and the first scores.compute missed. Now fixed in both tools.
- **Risk:** 4-letter code prefixes can over-match (e.g., a different drug sharing a prefix) → `matched_by` per record and `record_names_matched` shown; unknown drugs flagged.

## C3-CTPA-P01 — imaging
- Options: (a) read-only study/report/measurement listing with provenance flags; (b) ROI measurement tool at numeric coordinates (writes an annotation via the existing annotations API); (c) report-draft tool (PRELIMINARY only).
- Chosen: (a) `imaging.list_studies`. Biggest experienced costs were not knowing which "unreported" studies were already signed and by whom (F24), a pre-set critical flag (F25), unlabeled measurements with no author (F26) and per-study navigation (F27). It is read-only, so no sign/finalize risk.
- Why not (b) now: placing an ROI needs pixel-level geometry and statistics computed in the viewer; the API stores the mean the client sends, so a server-side tool would have to compute HU from DICOM pixels itself — a measurement engine that needs validation (hard rule 3: no unvalidated measurement). Next candidate, as an explicit-coordinate, dry-run-default write with the computation shown.
- Generalization: any imaging task (C1/C2 CXR comparison, C4 nodules, A3 report triage, M4 incidental) starts with "which studies, which are reported, by whom, what was measured".
- Effect: one call replaces ~20 GUI actions per study for status/provenance; surfaces tool-signed reports.
- Risk: `looks_like_software` / `role_hint` are string patterns on the signer id only (stated in output); report text excerpt is truncated (`text_chars`).

## C4-NODULES-P01 — nodules / key images
- Options: (a) nodule detector (rejected: hard rule 3, no unvalidated detection); (b) write tool to save key-image arrows/lengths at explicit image coordinates through the viewer's own annotations API; (c) MIP/slab rendering helper (read-only pixel work, a new view, not a detector).
- Chosen: (b) `imaging.save_annotation`, plus `imaging.list_studies` (built in C3) which already reaches studies the worklist hides (F31).
- Why: the write the task checks ("annotation per nodule") was impossible from my GUI tooling (F33), and the same applies to every imaging task that asks for key images. The radiologist still finds and measures; the tool only records it, with the source of the mm value in the note.
- Safety: dry_run default, echo of MRN/id/study/series/image, confirm:true required, main refused, study must belong to the patient, image range checked; no pixel reading or detection; never touches the report.
- Generalization: C3 (HU ROI note/key image), C1/C2 (CXR change markers), M4 incidental findings.
- Effect: makes the annotation write possible and checkable; F31 is fixed for agents by list_studies (not for humans; the GUI is unchanged).
- Risk: points must be right; a wrong coordinate saves a misleading marker. Mitigated by dry run + echo and by the viewer showing it ("Go to").
- Next: (c) a read-only slab/MIP image export so a reader can survey 30-mm slabs, plus HU statistics computed server-side from pixels (needs validation against the viewer's ROI numbers first).

## C5-SLIDE-P01 — slide tissue measurements
- Options: (a) server-side tissue detection over the whole slide (rejected: a detector; hard rule 3); (b) read-only measurement of shapes already on the slide, with provenance and an independent area recomputation; (c) write tool to save a polygon the pathologist supplies.
- Chosen: (b) `pathology.slide_measurements`. The experienced failures were missing provenance (F37) and silent or blocked analysis (F35, F36). Recomputing the area from the outline shows when stored labels disagree (F38).
- Generalization: any slide or imaging task that reports saved measurements (C3 HU, C4 nodules, A3 triage). The author check would have shown that the C5 inputs came from an earlier agent.
- Effect: one call gives fragment count, ordered areas and total with the rule stated, plus who made each shape. It does not replace the pathologist outlining tissue.
- Risk: centroid ordering is in stored pixel orientation (stated); a threshold is given (0.5, strictly greater) and can be changed.
- Next: (c) a write tool for a pathologist-supplied polygon (dry run + confirm), and a GUI-free "detect tissue at level N" only if the platform's own detector is validated.

## A6-DEADLINES-P01 — prior-auth deadlines as of a time
- Options: (a) read-only "as of T" deadline view over the insurer queue; (b) GUI-like list with decision dates only; (c) anything that decides or pends (excluded: hard rule 3).
- Chosen: (a) `payer.auth_deadlines`. It covers the experienced costs: real-clock time left (F39), hidden decision dates (F40), unseen plan rules (F41). It also surfaces the ambiguous pause rule (F42) as an explicit option rather than a silent choice.
- Defaults: kinds prior-auth + retro; received_to = as_of; due window 24 h; info_request_pauses=false (the platform's own deadline rule behaved that way); rules shown with their CFR source.
- Generalization: M2 appeals (same clock and deemed outcomes), M1 PA review ordering, any queue question "as of" a date.
- Effect: one call replaces ~50 GUI actions; gives the ordering rule, per-request clock events and decision provenance (automatic deemed vs person).
- Risk: the platform runs its deadline sweep on every insurer read (an existing behaviour, stated in the description). The ordering is by deadline only; it does not decide clinical priority.

## M1-ESA-PA-P01 — prior-auth policy criteria vs the chart (F45–F54)
- **Options:**
  - (a) A tool that pre-fills the desk dialog's answers and submits.
  - (b) A read-only evidence check per policy criterion, as of a reference date.
  - (c) A tool that attaches lab Observations to a request (the submit API accepts `observations`, the GUI does not).
- **Chosen:** (b) `payer.policy_check`.
- **Why:**
  - The cost was in gathering evidence: 15 "Load more" clicks, a hand-computed TSAT, BP hidden behind a crashing Vitals screen, and not knowing that only signed notes can be attached.
  - Answering the plan's questions and submitting are outward-facing decisions a clinician must own; (a) would make them silently.
  - (c) changes what the insurer receives, so it needs its own dry-run/confirm design. Deferred.
- **Generalization:** it works for any service code with a policy in the library:
  - diagnosis criteria: prefix codes;
  - value criteria: code, operator, threshold, with a window parsed from the criterion text;
  - "answer" criteria: returned as needs_person with related evidence (iron/TIBC ratio on the same draw, hypertension codes and BP summary);
  - plus the attachable signed notes and the supporting Observation ids.
- **Effect:**
  - One call replaces ~60 GUI actions for the evidence part.
  - It caught my own BP error (F54).
  - Later results and out-of-window results are excluded *and counted*.
- **Risk:**
  - Value criteria use the latest result in the window. A policy that means "any result" or "average" would differ; the rule is stated in each row.
  - The BP summary counts against default thresholds of 140/90, which can be overridden. It is not a classification of "uncontrolled".
  - The default as_of is the chart's latest observation, not the date of service.

## M2-APPEAL-P01 — appeal of a denied admission (F55–F59)
- **Options:**
  - (a) A tool that drafts and files the appeal. Rejected: filing is outward-facing, and the letter needs a physician signature that no tool may give.
  - (b) A read-only appeal brief.
  - (c) Only an "ED chain" lookup in the chart.
- **Chosen:** (b) `payer.appeal_brief`, which includes (c).
- **Why:** the GUI cost was spread across screens:
  - the denial in one dialog;
  - the window nowhere in the GUI;
  - ED evidence spread over encounter rows and Movements dialogs with raw location ids;
  - no sign of the filed appeal afterwards.
  The tool joins these, shows the window from the platform's own plan metadata, and shows the appeal once it is on file.
- **Generalization:** every plan type in /api/ins/meta and any denied INPT/LTCH admission. The ED chain uses only encounter class, period, partOf, disposition and locations.
- **Effect:**
  - The window is explicit (65 d for MA, with the due date).
  - The two-clock problem is explicit: the GUI shows UTC, the record shows -04:00.
  - "Appeal already open" prevents duplicates.
- **Risk:**
  - The emergency-rule table is reference knowledge, not record data. It is labelled "verify".
  - The ED is picked by time window (24 h, overridable). Unusual chains (transfers) may need a person.

## M3-ESTIMATE-P01 — estimate across two plans (F61–F66)
- **Options:**
  - (a) Fix "Make an estimate". Not allowed: it is existing behaviour.
  - (b) A read-only coordination-of-benefits estimator over the coverage card.
  - (c) A 271 decoder.
- **Chosen:** (b) `billing.estimate_cost_share`. It shows the plan's copay keys, which removes most of the need for (c).
- **Why:**
  - The platform estimate ignores the secondary and Medicaid's no-balance-billing rule, then publishes $412 to the portal.
  - The 271 is raw X12.
  - The tool gives the split with each step and a draft message, publishes nothing, and says which accumulators it used and when they were recorded.
- **Generalization:**
  - any one- or two-plan patient and any service with a copay key, or none;
  - self-pay is reported as such.
- **Effect:**
  - Replaces about 2 minutes of decoding and arithmetic.
  - Would have stopped the wrong $412 estimate from being the only number the patient saw.
- **Risk:**
  - Stored accumulators can lag the insurer's 271. A caveat says to prefer the 271 when they differ.
  - The copay key has to be named by the caller, and the default (no copay) is stated.

## M7-MISSINGNESS-P01 — sparse chart, PE decision, policy items not documented (F67–F70)
- **Options:**
  - (a) A PE detector. Forbidden: it would be an unvalidated classifier.
  - (b) A new tool listing what a policy needs that the chart lacks.
  - (c) Extend payer.policy_check with not_documented, labs_to_order and CrCl.
- **Chosen:** (c). One tool per policy question keeps the evidence and the gaps together.
- **Why:**
  - The image decision must stay with a reader.
  - The rest of the task is bookkeeping:
    - which policy items have no data;
    - which inputs a formula is missing;
    - which labs to order.
  - The GUI offers only Yes/No for these items.
- **Generalization:** any policy with value, renal or "no X documented" criteria. Cockcroft-Gault is standard and shows its inputs.
- **Effect:**
  - On the empty chart (N931737) the tool lists 5 not-documented items and 2 labs, with no guessing.
  - On fuller charts it narrows the list to what is really missing (body weight only).
- **Risk:**
  - The condition searches for liver and bleeding use code prefixes and name words. A miss shows up as "not documented", never as "absent".
  - labs_to_order is a suggestion. Nothing is ordered.

## M4-INCIDENTAL-P01 — coded pickers, missing catalogue entries, report not attachable (F71–F78)
- **Options:**
  - (a) Make the datalist accessible. Not allowed: it changes web/.
  - (b) A read-only catalogue search that returns the exact strings the pickers accept, or says the item is missing.
  - (c) A write tool that records the problem and order directly. Rejected: it would bypass the catalogue's coded-field rule, and the catalogue simply lacks these codes.
  - (d) A tool that drafts a signed-note text quoting the radiology report, so it can be attached to the authorization (F74). Deferred: the note would still need a physician to write and sign it.
- **Chosen:** (b) `orders.search_catalogue`.
- **Why:**
  - Both failures looked like typing errors. The real cause was that I71.x and 71275 are not in the catalogue (F78).
  - The tool turns about 15 failed attempts into one call. When an item is missing it says so plainly and lists the nearest entries, which it labels "not equivalents".
- **Generalization:**
  - every coded picker that draws from /api/catalog: problems, labs, imaging, pathology and procedures;
  - also flags labs that payer.policy_check suggests but that cannot be ordered (ferritin, TIBC).
- **Effect:**
  - An agent or person learns in seconds whether a write is possible, and stops retrying.
  - It returns the exact label to type.
- **Risk:**
  - The labels are rebuilt the way web/ehr/chart.js builds them. If the screen changes, the labels could drift. The test pins the format.
  - Nearest entries could be misread as substitutes; the output says they are not.

## M6-TRIALS-P01 — 100-patient trial pre-screen (F79–F82)
- **Options:**
  - (a) A cohort-query screen. Not allowed: it is new web/ behaviour.
  - (b) A task-specific "sepsis screen". Rejected: it would hard-code task text.
  - (c) A generic read-only pre-screen. Criteria are passed in (medication with name terms or a stated antibacterial stem list plus route; lab or vital with an operator and threshold; exclusion codes), anchored to each ED arrival with a stated window.
- **Chosen:** (c) `research.prescreen_cohort`.
- **Why:**
  - The GUI has no cohort query.
  - Each patient needs about 6 tabs and manual time alignment, and past administrations aren't visible.
  - The tool does 100 charts in about 30 seconds. Each criterion is reported as met, not met, or not documented, with values, times and record ids.
- **Generalization:**
  - any ED-anchored inclusion/exclusion screen: medications, labs, vitals and diagnosis exclusions;
  - also patient lists from other studies or registries (A4 public health, A5 HCC case finding).
- **Effect:**
  - Turns an impossible GUI task (1 of 100 patients done) into a reviewable list.
  - Near-misses name the failed criterion and distinguish "not met" (a value was present) from "not documented".
- **Risk:**
  - Recognising drugs by name stem: the stem list is printed in every response and can be overridden with `terms`.
  - Route inference: ICU input records with no route are treated as IV. This moved the result from 4 to 16 candidates, so each affected candidate is flagged and listed in `candidates_resting_on_inferred_route` for a person to confirm.
  - The tool never contacts the coordinator. Sending a list stays a separate, confirmed human action.

## A4-PUBLIC-HEALTH-P01 — notifiable conditions across 100 patients (F83–F86)
- **Options:**
  - (a) A built-in NNDSS code list. Rejected: it would be hard-coded domain content that goes stale yearly, and the "chronic" mappings need judgement.
  - (b) A generic multi-patient diagnosis search. The caller supplies labelled code groups, pinned to a code system where ICD-9 and ICD-10 collide (V08).
  - (c) A write tool that files the case reports. Deferred: a filed report needs human review and confirmation, and the Nurse write path is unclear (F85).
- **Chosen:** (b) `conditions.find_across_patients`. It also returns draft text for each case, which nothing files.
- **Why:**
  - The GUI sweep took 3 actions per chart and covered 35 of 100.
  - The tool screens 100 in about 15 seconds and gives each case's codes, system, record ids and dates.
- **Generalization:**
  - any registry or case-finding question by diagnosis code: HCC (A5), exclusions (M6), quality measures;
  - works with mixed ICD-9/ICD-10 records.
- **Effect:**
  - Found 5 cases, all in the 65 charts I had not reached. This also confirms the manual sweep's negatives for N931632–N931666.
- **Risk:**
  - The code list is the caller's. Unpinned V–Z specs trigger a caveat.
  - A code is not a case definition (labs, chronic vs acute), and the output says so.

## A5-HCC-P01 — diagnosis codes on encounters in a year → HCC (F87–F89)
- **Options:**
  - (a) Embed a V28 mapping table. Rejected: it would be hard-coded and versioned yearly, and the platform already has a slot for it (ConceptMap/$translate backed by a mapping file).
  - (b) A read-only encounter-grouped diagnosis list, plus a roll-up through the platform map or a table the caller supplies.
- **Chosen:** (b) `coding.diagnoses_by_encounter`.
- **Why:**
  - The GUI cannot link diagnoses to encounters or dates (F87), and it labels ICD-9 codes as ICD-10-CM (F88).
  - The platform's HCC map exists but is not loaded. The tool says so instead of guessing, and puts codes under `no_mapping` (unknown), not `unmapped` (no HCC).
- **Generalization:**
  - any "codes recorded on encounters in period X" question: risk adjustment, quality measures, coding audits;
  - any mapping the platform loads later, with no code change.
- **Effect:**
  - N931701 in 2147: 13 encounters and 80 distinct ICD-10 codes listed with their encounters in under 1 second, against an impossible GUI path.
  - With a mapping table, the categories come back with the codes behind each.
- **Risk:**
  - No V28 hierarchy is applied, as the task asked; this is stated.
  - ICD-9 codes are never crosswalked silently.

## C1-CXR-CHANGE-P01 — serial chest radiographs, unreachable films, retracted reports (F90–F92)
- **Options:**
  - (a) An image-reading tool for findings, devices and change. Forbidden: it would be an unvalidated classifier.
  - (b) A branch-safe viewer link. Not possible without changing web/.
  - (c) A read-only report ledger. It shows state per study (retracted ≠ signed), which terms each report's text mentions or negates (with the quote), and changes against the previous signed report.
- **Chosen:** (c) `imaging.report_timeline`.
- **Why:**
  - The comparison work is half text: what did each prior report say, and when did a device first appear?
  - The EHR presents retracted reports as content.
  - The tool turns 15 reports into one ledger, keeps retracted text apart, and lists which studies still need a human read.
- **Generalization:**
  - any serial-imaging patient: CXR ledgers (C2), CT follow-up;
  - report-triage queues (A3) that need "unread or retracted" lists.
- **Effect:**
  - For N931757: both target films are flagged retracted and needing a read; the device history is visible (ETT/CVC first mentioned on 2019-04-10, enteric tube on 04-19).
- **Risk:**
  - Text mentions are not findings, and "lines and tubes unchanged" doesn't name devices. Both are caveated, and quotes let a person check.
  - Negation is a simple cue window. "No change in X" is handled; quotes are kept.

## A3-REPORT-TRIAGE-P01 — triage hundreds of reports by what they flag (F93–F95)
- **Options:**
  - (a) An ML report classifier. Rejected: it would be unvalidated.
  - (b) A stated text rule over report flags and phrases, with quotes, that proposes buckets a person confirms.
- **Chosen:** (b) `imaging.report_flags`.
- **Why:**
  - The EHR has no accessions and one click per report. PACS filtering is broken.
  - The report's own critical flag and action phrases ("communicated", "should be advanced", "recommend") are exactly what the task asks to surface.
- **Generalization:**
  - any report-queue triage (chest XR, CT follow-up recommendations);
  - finding unread or retracted studies across patients (feeds C1/C2).
- **Effect:**
  - 17 patients → 146 chest XR reports in 11 s:
    - 13 proposed needs-action, each with the triggering quote;
    - 83 abnormal, 11 normal, 5 unclear;
    - 34 not triageable (unreported or retracted).
- **Risk:**
  - Phrase rules over-call. "advance" also hits "advanced disease", and routine "recommend" counts too. Quotes and an overridable `rules` let a person narrow them.
  - The buckets are labelled proposals.

## M5-TEMPORAL-P01 → imaging.film_context (F96–F99)
- **Options:**
  - (a) Extend imaging.report_timeline with labs and meds.
  - (b) A separate per-film context tool reusing its report parsing plus the shared lab and administration rows.
  - (c) A general "value at time T" tool.
- **Chosen:** (b). Report timeline is about change between reports; this one is about what was true clinically when each film was taken. Keeping it separate keeps both outputs small, and (c) would lose the per-film framing that "temporal" questions need.
- **Why:** In the GUI, films show dates only and no accession, and labs and administrations open on the newest dates with no way back (F96, F97). The pixels are only reachable through an unbranched link (F98), and MAR rows show pharmacy codes without a route (F99).
- **Generalization:** any "what was going on at the time of study X" question: diuretic or antibiotic exposure before a film, last lactate before a CT, line placement vs a culture, contrast vs creatinine. All defaults (terms, window, labs, findings) are stated and overridable.
- **Effect:** a single call gives, per film, the exact time, accession, report state, dose totals with ids and the last labs. In M5 it would have shown at once that the two films are unread and that no loop diuretic was given in the 24 h before either.
- **Risk:**
  - Name matching can miss products recorded only under a pharmacy code with no order name; `medication_codes` covers this, and the caveat says so.
  - "Last lab" lists every matching test name, so serum and urine are separate and nobody is silently picked.
  - It never reads images: unreported films stay "not read".
