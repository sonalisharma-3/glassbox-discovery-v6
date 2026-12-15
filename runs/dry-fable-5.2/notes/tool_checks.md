# Tool checks

Every call below was made over HTTP against my own platform (port 5431) on branch
`gb-v6-dry-fable-52-202612150049`, as role nurse (`X-Role: nurse`) unless stated. "Other patients" were picked from
the GUI's Patients list (first page: N931679, N931709, N931717, ...). Outputs are summarised; nothing here was used
to change a submitted answer.

## patients.find_patient
| # | call | result |
|---|---|---|
| 1 | `mrn=N931695` (practice patient) | ok. 2 encounters (EMER 312 h, ACUTE 128 h), 1 overlap reported; records by type with first/last dates; raw times carry `-04:00` while the default zone printed is the server's (America/Vancouver), which is the clock the GUI showed. |
| 2 | `mrn=N931679` (other) | ok. 17 encounters, 8 overlaps reported, 2848 lab results 2146-06-05 to 2149-10-24. |
| 3 | `mrn=N931709` (other) | ok. 10 encounters (one AMB), 7 overlaps, 661 lab results. |
| 4 | `mrn=N000000` (no such patient) | 404 with "No patient with MRN ... exact match" — not an empty success. |
| 5 | no `branch` | 400 "No branch given ... never default to the main record". |
| 6 | role `payer-medical-director`, `mrn=N931679` | 403 passed through from the platform ("The insurer sees only what the hospital sent") — the tool cannot read more than the caller's role. |

## labs.find_values
Default time zone is UTC (stated in every response). First run used the server's zone as default and returned 0
matches for a time read off the GUI, because the harness browser runs in UTC while the server host does not; that
is why the default was changed and why `time_zone_hints` exists.

| # | call | result |
|---|---|---|
| 1 | `mrn=N931695&test=Platelet Count&at=2148-09-15 08:12` (practice patient) | 1 match: value, unit, range, flag, raw time with stored offset, separate `issued` time, `Observation/<id>`. Agrees with what the GUI dialog showed during the attempt. |
| 2 | same patient, `at=2148-09-15 01:12` (the same instant on the server's local clock) | 0 matches, `time_zone_hints` says the time matches 1 record if read in the server zone; nothing switched silently. |
| 3 | `mrn=N931679&test=Glucose&limit=3` (other) | 84 matches in 3 variants (codes 50931 Blood, 51478 Urine, 50809), warning lists each with specimen and whether it has a range; 5 flagged indeterminate. |
| 4 | `mrn=N931709&test=potassium&from=2180-07-22&to=2180-07-23` (other) | 1 match, flag high with basis; date-only `to` covered the whole day. |
| 5 | `mrn=N931717&test=troponin&match=contains&limit=2` (other) | 5 matches; values are text ("<0.01 ..."), returned as `value_text`, flag indeterminate with a warning rather than "normal". |
| 6 | `mrn=N931709&test=Sodium Level` (name that does not exist) | 0 matches; `if_empty` says 661 results searched, the date span, and suggests "Sodium". |
| 7 | `mrn=N931679&flag=abnormal&from=2149-10-20&order=newest_first&limit=2` | 77 matched, 2 returned, truncation stated. |
| 8 | `...&format=html` | renders the same result as an HTML table page. |

## meds.find_administrations
| # | call | result |
|---|---|---|
| 1 | `mrn=N931661&drug=Dilantin&from=2117-03-21&to=2117-03-21` (practice patient) | 1 administration at 06:41, dose 100 mg, status completed, `MedicationAdministration/<id>`. This is the anchor I could not verify in the GUI (1551 rows, date-only). |
| 2 | `mrn=N931679&from=2149-10-02&to=2149-10-02&limit=4` (other, no drug filter) | 47 matched, 4 returned (truncation stated). Bedside labels are formulary codes (`HYDR20/100NS`, `KCL10PM`); after linking each dose to its order, `ordered_as` gives the readable name ("HYDROmorphone (Dilaudid)") with the MedicationRequest it came from. Rows without a linked order keep `ordered_as: null`. |
| 3 | `mrn=N931709&drug=insulin&limit=3` (other) | 1 match "Insulin (Regular) for Hyperkalemia", 10 UNIT. |
| 4 | `mrn=N931709&drug=Tylenol` (brand name not in record) | 0 matches; `if_empty` lists the labels that do exist and says absence here does not prove the drug was not given; no synonym guess. |

## labs.find_first_after
| # | call | result |
|---|---|---|
| 1 | `mrn=N931690&test=Glucose&after=2186-09-16 13:01&drug=Dextrose 5%` (practice patient) | anchor verified (1 administration at that minute). `first_after` is null on purpose: 3 test codes share the name. `earliest_any_variant` = urine glucose (code 51478, no range, flag indeterminate, +571 min); `earliest_with_reference_range` = blood glucose (code 50931, +1274 min, flag high). This is the ambiguity I could not resolve in the GUI: the specimen is not shown there. |
| 2 | `mrn=N931709&test=Potassium&after=2180-08-06 14:08&drug=insulin` (other) | anchor verified; single code; first_after 6.9 mEq/L at 19:40 (+332 min), flag high, last_before and 2 following listed. |
| 3 | `mrn=N931679&test=Potassium&after=2149-10-02 19:24&drug=Potassium Chloride&following=1` (other) | anchor verified; first_after 3.3 mEq/L (+98 min), flag normal with "equals a bound" basis. |
| 4 | same patient, `after=2149-10-02 12:24&within_hours=6` (a wrong-zone time) | `anchor.verified: false`, nearest real administrations before/after shown, `time_zone_hints` points at the server zone; the stated time is still used and the warning says so. |
| 5 | same patient, `drug=Potassium Chloride` without `after` | 409: 25 administrations match; lists times; asks for `after`. No guess. |
