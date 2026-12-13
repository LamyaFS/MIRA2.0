# MIRA 2.0 — physical testing checklist (Kinect v2 on the Windows laptop)

Record every result as **Pass / Fail / Not tested**, with the date, the people
present and any numbers measured. Nothing here counts as validated until it has
been done with the real camera. Use only the synthetic demo accounts.

Before starting: Kinect powered and on a USB 3.0 port, Kinect SDK 2.0 installed,
local Supabase running, pose service started with `source = kinect_v2`,
dashboard and phone app open (see `INSTALL.md`).

## Stage 1 — Camera foundation

| # | Check | How | Result |
|---|---|---|---|
| 1.1 | Kinect detected | Dashboard camera card shows "Kinect v2 — RGB and depth: available" | |
| 1.2 | Frame rate | `/v1/health` `fps` (record the value; expect about 15–30) | |
| 1.3 | YOLO latency | `/v1/health` `inferMs` on the RTX 4070 (record) | |
| 1.4 | Depth valid | One person 1.5–3.5 m away: all 12 joints green on the visibility figure | |
| 1.5 | Colour–depth alignment | Raise right arm: right wrist dot reacts, not the left (mirror check `passed`) | |
| 1.6 | Too close / too far | Stand at 0.5 m and 4.5 m: joints turn red, no crash | |
| 1.7 | Unplug the Kinect while running | Dashboard shows camera lost; no stale counts; replug and recover (record steps needed) | |
| 1.8 | Switch Kinect → laptop camera → Kinect before a session | Capabilities change; tracking and identities reset | |
| 1.9 | Switch refused during an active set | Dashboard/pose service refuse (409 `set_active`) | |

## Stage 2 — One patient

| # | Check | Result |
|---|---|---|
| 2.1 | Therapist records face consent for Demo Patient 1 in the app | |
| 2.2 | Patient links (QR); face captured at MIRA; status becomes "Enrolled" in the app | |
| 2.3 | Identification: slot A shows Linked → Identified (face) → Ready | |
| 2.4 | Visibility figure: "Ready! We can see you." after 2 s all green | |
| 2.5 | Rep counting per exercise (count 10 real reps each; record counted value): E1 __ E2 __ E3 __ E4 __ E5 __ | |
| 2.6 | Bout check after 5 reps: correct exercise gives `match` (record confidence) | |
| 2.7 | Set verification after a correct set: "Verified" (record predicted, confidence, margin) | |
| 2.8 | Wrong exercise on purpose (arm lifts during Squat): "wrong exercise" message, Repeat / Demonstration / Continue offered | |
| 2.9 | Repeat set: new attempt, counter reset, same set number; therapist app shows both attempts | |
| 2.10 | Scoring: shows "not available" (until MIRA15 is installed); no numbers anywhere | |
| 2.11 | Session summary and therapist results match what happened | |

## Stage 3 — Background people

| # | Check | Result |
|---|---|---|
| 3.1 | A second (non-enrolled) person walks behind: patient counts unchanged | |
| 3.2 | Second person does the same exercise beside the patient: only the patient's reps count | |
| 3.3 | An enrolled patient who is NOT in the session stands in view: not identified, never counted | |
| 3.4 | Someone walks between patient and camera: slot becomes uncertain, counting pauses, resumes after reconfirmation | |
| 3.5 | Patient leaves and returns: not silently re-assigned; reconfirmed by face or staff | |

## Stage 4 — Two-patient group

| # | Check | Result |
|---|---|---|
| 4.1 | Therapist creates a 2-patient group with a shared plan; both phones list it | |
| 4.2 | Both scan the SAME QR; lobby shows Linked 1/2 then 2/2; nobody else can join | |
| 4.3 | Positioning message spoken; both identified; record the spacing used (metres between patients, distance to camera) | |
| 4.4 | Different speeds: each counter independent (record counts vs. actual) | |
| 4.5 | Early finisher rests on their own timer; the other continues | |
| 4.6 | One patient repeats a set; the other's results unchanged | |
| 4.7 | Crossing paths: no identity swap (record any swap) | |
| 4.8 | Therapist app: each patient's results separate and correct | |

## Stage 5 — Three-patient group

Repeat Stage 4 with three patients. Additionally record:

* usable floor area and spacing; whether all three fit in the Kinect's view
  (about 70° horizontal) with whole bodies visible;
* face recognition distance that works (metres) and lighting;
* identity switches, missed or extra reps per patient;
* `fps` and `inferMs` with three people;
* dashboard readability from 2–3 m.

Three-patient operation is shown as supported only if this stage passes.

## Stage 6 — Full demonstration

Therapist app → group assignment → shared QR → identification → positioning →
exercise → set verification → individual results → therapist review.
Record the time taken and every problem seen.

## Laptop camera (today)

| # | Check | Result |
|---|---|---|
| W.1 | Laptop camera selected; capabilities say "no exercise recognition or scoring" | |
| W.2 | Visibility figure uses keypoint confidence only (no depth) | |
| W.3 | Rep counting E1, E2, E5 work; E3, E4 shown as unavailable | |
| W.4 | Set completes as "unverified (no depth)"; therapist app shows "Limited session (laptop camera)" | |
| W.5 | Frame rate, with the dashboard closed or no session running: restart the pose service with `webcam_fourcc = MJPG` in `config.ini`. The start-up log names the negotiated format and driver fps; health `fps` should rise from 7.3. If it stays near 7, repeat in good light (auto-exposure). Keep `MJPG` only if tracking and face recognition look the same. | |
| W.6 | Attempts: complete an exercise right after its last set; skip an exercise mid-set. In Studio, `set_attempts` has no `in_progress` row for either exercise, and the skipped one's open attempt is `abandoned` / `exercise_skipped` | |
