# Tool checks (calls on the live branch gb-v6-opus-55-202612150112)

## labs.find_values / meds.find_administrations / patient.resolve (A1)
| Tool | Patient | Call | Result |
|---|---|---|---|
| labs.find_values | N931695 (practice) | analyte Platelet Count, at 2148-09-15 08:12 | 163 K/uL, range 150-440, normal, time UTC 08:12 (record local 04:12 -04:00) - matches GUI |
| labs.find_values | N931690 (practice) | Glucose, anchor_medication Dextrose 5%, anchor_time 2186-09-16 13:01 | blood 157 mg/dL 2186-09-17 10:15 high; note lists urine code 51478 excluded; with specimen:any first = urine 300 22:32 (no range, flag null) |
| labs.find_values | N931640 (other) | Potassium from 2170-02-24 to 2170-02-26 | 1 row 3.4 mEq/L normal |
| meds.find_administrations | N931640 (other) | names [sodium chloride] | 59 administrations in 2 named groups; names from orders |
| patient.resolve | N931633, N931640 (other), NOPE | | ids, 3 and 6 encounters, offsets -04:00/-05:00; NOPE -> explicit 404 error row |

## labs.fluid_criteria (A2)
| patient | call | result | matches GUI? |
|---|---|---|---|
| N931641 (practice) | patients:[...] default | pleural 2131-05-29 12:38: protein 0.53, LDH 1.22, exudate | yes (GUI hand calc) |
| N931663, N931693 (practice) | default | pleural cannot-determine, missing serum TP & LDH within 24 h | yes |
| N931720 (practice) | default | pleural cannot-determine; 7 ascites samples, none with albumin ("not applicable") | yes; tool found 6 ascites samples I had not seen in GUI |
| N931709 (practice) | default | ascites 2180-05-07 14:11 SAAG > 2.3 (censored "LESS THAN 1.0"), yes; 2 samples without albumin | yes |
| N931640 (other) | default | explicit "No pleural / No ascitic results (553 searched)" | n/a (no fluids) |
| N931690 (other) | default | explicit none notes (3499 searched) | n/a |

## conditions.find / scores.compute (C6)
| patient | call | result | vs GUI |
|---|---|---|---|
| N931690 (practice) | scores ckd | ACR 3043.1 at 2191-01-28 06:36; Cr 2.9 at 13:05; age 57 M; eGFR 24.5 G4 A3 | same as GUI |
| N931686 (practice) | scores kdigo_aki vancomycin IV | admission OBSENC 2135-01-16: baseline 1.1, peak 2.7, stage 2, onset 2135-01-22 07:27; segment level: baseline 1.0 | GUI used the segment (1.0); tool shows both |
| N931709 (practice) | scores child_pugh | latest admission 2180-08-06: bili/alb/INR 2+2+2, ascites 2 (ICD-9 78959), enceph 1 = 9 B; near-miss "with hepatic coma" codes listed | GUI gave 8 B (used ACUTE segment 07-23) |
| N931709 (practice) | conditions.find codes R18.x,K70.31,789.59,K72.90,K76.82,572.2 | 6 x 789.59; none of the others; systems ICD-9 | GUI showed no codes |
| N931640 (other) | ckd / child_pugh / kdigo / conditions | explicit cannot-determine (no ACR; no bili/albumin; no vancomycin); 0 of 18 ICD-10 conditions for 584.x/N17.x | n/a |
| N931641 (other) | kdigo vancomycin | 19/20 admins have no route (reported), admission OBSENC 2131-05-23, stage 0 | n/a |
| N931720 (other) | kdigo vancomycin; conditions 584.x | stage 2 onset 2116-12-04 23:24; 1 AKI code among 81 ICD-9 | n/a |

## meds.exposure_window (C7) + shared drugMatcher
| patient | call | result | vs GUI |
|---|---|---|---|
| N931661 (practice) | 19-drug list, end 2117-03-22 05:40, 72 h | pip-tazo 05:41 (ZOSY4FPB; ICU dup 05:47, boundary note), TMP-SMX 08:08 (BACTDS), vancomycin IV 22:00 (VANC1F; ICU dup 22:16); first pip-tazo; unmapped codes listed | same as GUI |
| N931686 (other) | 5 drugs, whole record | vancomycin first 2135-01-22 00:41 (VANC750F) — earlier than the 01:30 ICU record; IBUP400 surfaced in unmapped list | GUI (C6) only saw 01:30 |
| N931720 (other) | 5 drugs, whole record | furosemide first 2116-12-04 15:01; vancomycin 2116-12-08 01:31; D5NS unmapped | n/a |
| N931686 | scores.compute kdigo_aki (after matcher change) | anchor VANC750F IV 00:41; admission 2135-01-16; baseline 1.1, stage 2, onset 2135-01-22 07:27 | unchanged result |

## imaging.list_studies (C3)
| patient | call | result | vs GUI |
|---|---|---|---|
| N931737 (practice) | radiologist | 1 CT CTPA, read, final by radiologist 2026-12-15 01:53 (my GUI sign), critical false; 3 unlabeled measurements: ROI 11884.67 mm2 + length 98.22 mm by u-561f… (2026-11-17), probe -640 by radiologist (2026-12-13) — none mine, no ROI mean stored | GUI listed the 3 measurements without author/time |
| N931733 (practice) | radiologist | primary report status appended, signed agent-native:physician 2026-12-05 23:57 → software + physician-role flags; 1 addendum (mine) | GUI showed signer only inside report panel |
| N931734 (practice) | radiologist | addenda: entered-in-error by radiologist 2026-12-14 22:30 (pre-session), final by radiologist 01:49 (mine) | not visible as a list in GUI |
| N931640 (other) | radiologist | explicit "No imaging studies found" | n/a |
| N931709 (other) | radiologist, no measurements | 4 DX, 1 unread, 3 read with no signer recorded (flagged) | n/a |
| N931720 (other) | radiologist, modality XR | 23 studies; signed-with-no-signer flag | n/a |
| N931737 | as physician | works with the caller's role (read allowed) | n/a |

## imaging.save_annotation (C4)
| patient | call | result |
|---|---|---|
| N931742 (practice) | length, image 41, 10 px at 0.55 mm, dry run | 5.5 mm; echo MRN/id/study/series 5401/"41 of 99"; nothing saved |
| N931744 (practice, hidden from GUI worklist) | arrow, image 30, dry run | echo series 5434 "30 of 65" |
| N931745 (practice) | arrow image 200 | refused: image must be 1..117 |
| N931744 + N931745's study | arrow | refused: study belongs to N931745, nothing saved |
| N931742 | BRANCH=main, confirm | refused: main record |
| N931742 | arrow image 3, dry_run:false, confirm:true, as physician | SAVED Observation/4278c880… by agent-physician (the platform allows physicians to annotate). Seen in the viewer Measurements list as "Arrow (series 5401, image 3)", then removed there with Remove (now Measurements (0)). Unintended real write; cleaned up. |

## pathology.slide_measurements (C5)
| patient | call | result | vs GUI |
|---|---|---|---|
| N931738 (practice) | defaults | 1 slide, 0.2523 µm/px, 59759x43678; 3 tissue polygons by agent-native:physician 2026-12-05 (method "imaging_slide_fragments: platform tissue detection"); recomputed 3.874 / 13.709 / 14.763 = 32.346 mm2 vs stored 3.864 / 13.605 / 14.473 (one > 2% mismatch flagged) | GUI labels = stored values; no author shown |
| N931738 | min_area 5, classes [tissue] | 2 fragments (top 13.709, bottom 14.763), 3.874 listed as excluded_small | n/a |
| N931738 | as physician | readable | n/a |
| N931739 (other) | defaults | explicit "No whole-slide images found" | n/a |
| N931640 (other) | defaults | explicit "No whole-slide images found" | n/a |
| N931700–N931760 sweep | defaults | only N931738 has a slide on this branch (no third patient with a slide to check) | n/a |

## payer.auth_deadlines (A6)
| reference / window | call | result | vs GUI |
|---|---|---|---|
| 2026-12-01 12:00, received 11-14..12-01 (practice) | default | 21 in window, 7 open; overdue AU1AFA26E5, AU25F854EF, AUF1676A09; due 24 h AU4E667F3E, AU84D463CD; order + AU03E8F6DE, AU24CB0199; 9 retro decided at receipt (all checked, I opened only 1 in the GUI) | identical to my GUI answer |
| same | info_request_pauses:true | overdue only AU1AFA26E5; 5 with no deadline (paused) | shows the F42 ambiguity |
| 2026-12-10 12:00, received 12-01..12-10, 72 h | default | 15 in window, 6 open, due AUB15C6BF5 | n/a |
| 2026-11-25 00:00, no window | default | 6 open; overdue AUC04917D0 | n/a |
| as physician | default | 403 "This belongs to the insurer" (platform permission, passed through) | n/a |

## payer.policy_check (read-only) — after commit, server restarted
| Call | Role | Result | Checked against |
|---|---|---|---|
| N931701 J0885 as_of 2148-01-27 | physician | Plan 1 MA, auth needed, policy SIM-ESA-CKD--v1.<br>ckd met (N18.4/N18.3/N18.9 on the list); hgb 8.1 g/dL 2148-01-27 06:55 met (11 later excluded, 46 outside 30 d); ferritin 382 ng/mL met; tsat needs_person, computed 40.9% (iron 56 / TIBC 137, same draw); bp needs_person, 401 readings, 30 d systolic 50–142 (1 ≥140), diastolic 36–118 (6 ≥90).<br>Signed note listed. | My GUI values for hgb/ferritin/iron/TIBC match.<br>BP readings contradict my GUI finding of "no BP" → F54. N18.4 was not seen in the GUI. |
| N931702 J0885 (default as_of → 2141-08-02 13:03) | physician | Plan 4 marketplace, auth needed. hgb 13.9 not met; ckd and ferritin unknown "not documented"; tsat not computable; 171 BP readings. | Missing data is reported as missing, not as negative. |
| N931720 J0885 as_of 2117-10-27 | physician | Plan 5 Traditional Medicare: auth **not** needed. Ferritin 1041 met; hgb 12.6 not met; tsat 12.2%; BP panel components expanded (5 systolic, 112–125). No signed notes → attach warning. | Component panels handled after a fix. |
| N931640 J0885 (default) | physician | Plan 1, ckd unknown, hgb/ferritin unknown, no BP readings → "NOT documented either way". | Missingness path. |
| N931701 J0885 | billing-specialist | Same result (the need check is allowed for this role). | Role passthrough. |
| N931701 99213 | physician | "No usable policy found for 99213", auth not needed. | No-policy path. |

- Fixes made during checks:
  - TIBC name regex: "Iron binding capacity".
  - Default as_of: was wall-clock now, which made every date-shifted result "later"; it is now the chart's latest observation, stated in the output.
  - Diagnosis absent from the chart: now "unknown", not "not-met".
  - BP panels with components are expanded.
- Only POST made: /api/ins/auth/need (a calculation; it stores nothing). Tests assert that no other non-GET call happens.

## payer.appeal_brief (read-only) — after commit, server restarted
| Call | Role | Result | Checked against |
|---|---|---|---|
| AU91CC9ABB | coder | MA, 65 d, due 2027-02-04, 51 d left.<br>ED 2156-05-11 15:29 UTC / 11:29 record (-04:00), disposition ADMITTED, AMBULANCE; Emergency Department → SICU/MICU; admitted 18:49 UTC / 14:49 record.<br>My appeal shows as level 1, open; signed letter on file. | GUI times (UTC) match my M2 answer. The record clock is 4 h earlier, which the GUI never shows. |
| AUD9D8850D (N931714) | coder | ED 2172-03-13 00:52 UTC / 03-12 20:52 record → ACUTE 05:46 UTC. No appeal, no letter. | ED-chain path, no appeal yet. |
| AU6CFCAB13 (N931653) | coder | ED disposition **OTHER** (not ADMITTED); ED → PACU → SICU; admitted ~8.5 h later. | Shows a case where a person must judge the ED link. |
| AU0B4CA095 (N931642) | coder / physician | The admission's UTC date (07-04) differs from the record date (07-03); both matched. | Date-boundary handling. |
| AU3C50F317 (J0885) | coder | Not an admission: no ED section; window still given. | Non-admission path. |
| AUNOPE0000 | coder | 404 "No such auth", passed through. | Error path. |

- Fix during checks: ED locations now come from all ED encounters in the window. The ED visit carried none; the parent encounter held them.

## billing.estimate_cost_share (read-only) — after commit, server restarted (all calls as scheduler)
| Call | Result | Checked against |
|---|---|---|
| N931639 allowed 412, secondary 230 | Plan 3 pays $0 (all $412 to the deductible, $1,500 left); Medicaid pays $230 (lesser of 412 and 230 − 0); patient owes $0 (the remaining $182 is not billed to a Medicaid member). Copay keys: Plan 3 [emergency, office-visit]. | Matches my M3 answer. The 271 copays (86 = $250, 30 = $30) correspond to these keys, so CT has no copay. |
| N931701 allowed 412 | Plan 1 MA: $412 to the deductible (of $500), patient owes $412. No secondary. | Single-plan path. |
| N931652 allowed 150, service office-visit | $20 copay; plan pays $130. | Copay path. |
| N931720 allowed 2000 | Plan 5: deductible $257 + 20% of $1,743 = $348.60 → patient $605.60, plan $1,394.40. | Deductible + coinsurance path. |

## payer.policy_check (not_documented / labs_to_order extension) — after commit, server restarted, as physician
| Call | not_documented | labs_to_order | Checked against |
|---|---|---|---|
| N931737 1364430 (default as_of 2026-12-13) | VTE diagnosis; creatinine within 30 d, weight, age, sex; platelets; liver disease; bleeding | Creatinine, Platelet count | The chart holds only the CT, so all are missing. This matches the GUI (no labs, no demographics). |
| N931701 1364430 as_of 2148-01-27 | VTE diagnosis; body weight; liver disease | none (creatinine 1.9 on 2148-01-27, platelets present) | GUI header "Last Wt —". 5 bleeding-related codes were found and listed for a person to read. |
| N931652 1364430 | VTE diagnosis; body weight | none | 1 liver and 4 bleeding conditions found and listed. |
| N931701 J0885 as_of 2148-01-27 | [] | [] | Unchanged from the earlier check (regression). |

## orders.search_catalogue (read-only) — restarted server, branch only
The catalogue is not per-patient, so queries were taken from three patients' tasks.

| Caller | Context | Queries | Result |
|---|---|---|---|
| physician | N931734 (aortic root) | I71.2x, 71275, "ct angiogram chest", "aortic aneurysm" | All 4 not in catalogue. Nearest for 71275: CT Chest without contrast (71250). For the words query: CT Chest (24627-2) and 71250. |
| physician | N931701 (ESA / CKD) | N18.3x, J0885, ferritin, "iron binding" | N18.3x gives "N18.30 Chronic kidney disease, stage 3 unspecified". J0885, ferritin and TIBC are not orderable. |
| physician | N931737 (PE) | I26.x, creatinine, platelet | "I26.99 Other pulmonary embolism without acute cor pulmonale"; "Creatinine · LOINC 2160-0"; "Platelets · LOINC 777-3". |
| physician | kind=order | I10 | Not found among orders (it is a problem); the stated default is overridden. |
| coder | — | 71250 | Exact hit; readOnly true; as_role coder. |

Fix after the first run: matching was by substring ("ct" hit "acute"), so it now matches whole words or word prefixes. The catalogue reports `verified: false`, and the tool passes that on.

## research.prescreen_cohort (read-only) — restarted server, branch only
Run after the M6 answer line was submitted. The answer was not changed.

| Caller | Input | Result |
|---|---|---|
| administrator | N931632–N931731 (100 patients); 24 h; IV antibacterial; lactate ≥ 2.0 (names + LOINC 2524-7/32693-4); SBP < 100 (8480-6); exclude N18.6, 585.6, Z99.2, V45.1x | **First run:** 4 candidates (N931639, N931660, N931663, N931705), all with a recorded IV route. Near-misses showed "route not recorded" counted as "not met", which was wrong. **Fixed:** an unrecorded route is now "not documented", and ICU input records are taken as IV with a stated basis. **Final run:** 16 candidates, 12 of them resting on the inferred route (listed); 2 excluded after meeting the criteria (N931678, N931690: N18.6/Z99.2); 27 with no ED visit; 39 near-misses. 0 errors and 0 not found; about 28 s. |
| administrator | mrns N931638, N931641, N931650 | N931641's near-miss detail lists the 15 drug names in the window (no antibiotic). N931638 and N931650 are now candidates on the inferred IV route. |
| billing | N931632, lactate only | Runs; the platform lets billing read charts (as_role billing, readOnly). |
| physician | no criteria | 400 "criteria is required (no default criteria are assumed)". |

**Open question:** whether ICU input rows are always IV in this record. The tool states this assumption rather than hiding it.

## conditions.find_across_patients (read-only) — restarted server, branch only
Run after the A4 answer line was submitted. The answer was not changed.

| Caller | Input | Result |
|---|---|---|
| nurse | N931632–N931731; 9 labelled groups of ICD-9/ICD-10 specs, all pinned; draft_title "Public health case report" | 100 screened in 15 s; 0 not found, 0 errors; systems on record: ICD-9 and ICD-10. 5 cases: N931675 (HCV 070.70, HBV 070.32), N931679 (HCV 070.54, B18.2), N931690 (HBV B18.1), N931707 (HIV B20/Z21/V08, HCV 070.70/070.54), N931709 (HIV V08, HCV 070.54/070.44/070.71/070.70). None is in N931632–N931666, which agrees with my manual sweep. |

- **Caveat seen:** ICD-9 070.70 is "unspecified hepatitis C without hepatic coma", which is not explicitly chronic. I put it in my query's "chronic" group, so a person should judge those rows. The tool reports the exact code for that purpose.
- **Unit tests** cover the ICD-9 V08 vs ICD-10 V08 pin and the unpinned caveat (3 tests).

## coding.diagnoses_by_encounter (read-only) — restarted server, branch only
Run after the A5 answer line was submitted. The answer was not changed.

| Caller | Input | Result |
|---|---|---|
| coder | N931701, year 2147, model V28 | 13 encounters, 80 distinct ICD-10 codes (e.g. D63.1, E11.22, E11.621). The platform map is not loaded, so 0 categories and 80 under no_mapping, with the note "No mapping loaded … unknown, not no HCC". |
| coder | N931652, year 2156 | 10 encounters, 52 codes, all ICD-9, so all under no_mapping with the ICD-9 note. The "no mapping loaded" note correctly does not appear (fixed after the first run). |
| coder | N931737, from 2026-01-01 | 0 encounters, 0 codes, no notes. |
| coder | N931701, 2147, AMB only, mapping_table {E11.621: CAT-PLACEHOLDER} | 1 encounter, 24 codes; category CAT-PLACEHOLDER ← E11.621; 23 unmapped. |
| billing | N931701, 2147 | Runs as billing (platform permits reads); readOnly. |

**Fix after the first run:** without a loaded map, the codes had landed in `unmapped`. They now go to `no_mapping`, and the note appears only when ICD-10 codes were queried.

## imaging.report_timeline (read-only) — restarted server, branch only
Run after the C1 answer line was submitted. The answer was not changed.

| Caller | Input | Result |
|---|---|---|
| radiologist | N931757, XR, chest | 17 studies; CXP13195016 (2019-05-25) and CXP13195017 (2019-06-03) listed as retracted and needing a read. Ledger: ETT and CVC newly mentioned on 2019-04-10, enteric tube on 2019-04-19, effusion on 2019-03-05. Retracted text shown only under retracted_report_mentions. |
| radiologist | N931737 (CT) | 1 signed study; atelectasis and pleural effusion mentioned; no comparison (no prior). |
| radiologist | N931734, CT | 1 signed study; consolidation and atelectasis mentioned; pleural effusion, pneumothorax and hilar/mediastinal negated. |

**Fixes after the first run:**
- "Right pleural effusion resolved" was read as present; added a post-term cue.
- "NO CHANGE IN … OPACITIES" was read as negated; added the "no change" exception.
- Short terms now need a word end ("port" ≠ "portable").

**Known limit:** text-only change flips when a report says "lines and tubes unchanged" without naming them. This is caveated.
| radiologist | N931766, XR (after the C2 answer was submitted) | 19 studies; CXP35776018 and CXP35776019 report_state none (no report), listed as needing a read. The last signed report (CXP35776017) mentions chest tube, PICC, enteric tube, opacity, effusion and cardiomegaly. This corrected my F93 wording. |

## imaging.report_flags (read-only) — restarted server, branch only
Run after the A3 answer line was submitted. The answer was not changed.

| Caller | Input | Result |
|---|---|---|
| radiologist | the 17 A3 patients, XR, chest | 146 reports in 11 s. Proposed: 13 needs-action, 83 abnormal, 11 normal, 5 unclear, 34 not triageable. Every needs-action row quotes its trigger (e.g. "NG tube … should be advanced", "entered into the critical results dashboard", PICC "would need to be withdrawn 2.0 cm"). 0 not found. |

- **Unit tests:** negated action ("No critical finding") is ignored; rule order; a retracted report is not triageable; non-chest/CT rows are filtered out.
- **Observed over-call risk:** the "advance" and "recommend" phrases. Caveated; rules can be overridden.

## imaging.film_context (read-only) — restarted server, branch only
Run after the M5 answer line was submitted. The answer was not changed.

| Caller | Input | Result |
|---|---|---|
| physician | N931650, XR | 10 studies with exact times (the EHR shows dates only). The last two films have report_state none, so findings are "not read". No loop-diuretic administrations fall in any 24 h window; a build-time check of the chart confirmed that the last 2153 furosemide administration was on 03-31. The last creatinine before each film shows both "Creatinine" and "Creatinine (serum)" rows. NT-proBNP/BNP: none on record before these films. |
| physician | N931650, medications ["e"], from 2153-04-13 | Sanity check that the window works: 2 / 40 / 82 / 39 administrations listed per film, so the empty diuretic result is real, not a matching failure. |
| physician | N931757, XR | 17 studies. Retracted reports show "not read: no signed report"; signed CXP…015 mentions edema and effusion. No labs/meds on record before these films: stated as "none on record". |
| physician | N931766, XR | 19 studies. Two unreported films need a read; the signed report mentions effusion and does not mention edema. |
| physician | N931650, medications [""] | Rejected with 400 (an empty term had matched nothing silently). |
| physician | N931650, from 2155-01-01 | listed 0 of 10: no imaging in that period, stated by counts. |

- **Unit tests:** window bounds (a dose more than 24 h before and one after the study are excluded); not-done excluded; route-not-recorded kept apart from IV; route filter count; last lab before (not after) the study; "NTproBNP" matches "NT-proBNP" while "Creatine Kinase" does not match creatinine; unknown finding label rejected.
