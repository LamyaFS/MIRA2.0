# MIRA 2.0 — consolidated physical testing

Two sessions replace the earlier stage list. Record every row as **Pass / Fail /
Not tested** with the date, the people present and the numbers measured. A row
counts as physically tested only after it was done with the real camera and real
people. Nothing here is clinical validation. Use only the local test accounts
(`INSTALL.md` → Demo accounts).

Start the stack first (`INSTALL.md` → Daily start). The laptop must be on mains
power; light the patients from the front.

## Session A — laptop camera (about 90 minutes)

**Who:** you (staff), 2 more people (Patients B and C), a phone with Expo Go.
**Accounts:** the seeded demo patients A / B / C (or the local Test Patient One /
Two / Three created on 2026-12-14; not in the seed), the demo therapist.

### A1. Camera and recovery (staff only)

| # | Check | Result |
|---|---|---|
| A1.1 | Pose log at start: `webcam 0 opened (… format …)`, no "stalled" line at start-up. Record format and `frames/s` | |
| A1.2 | `/v1/participants`: `cameraLive: true`, `cameraState: "running"`; if `lowFrameRate: true`, the dashboard shows the "add light" hint, nothing alarming | |
| A1.3 | Cover the lens with a hand for 5 s: joints clear (no stale green), then return | |
| A1.4 | Unplug/disable the webcam for 10 s, then restore it: "Camera reconnecting…" banner, the service reopens the camera by itself (log `reopening`), no restart by hand | |
| A1.5 | Leave the system idle 60 min, then check `frames/s` (the earlier slowdown) and record | |

### A2. Face enrollment before rehabilitation (Patient One)

| # | Check | Result |
|---|---|---|
| A2.1 | Therapist app: Test Patient One shows "Consent recorded – enroll at MIRA" | |
| A2.2 | Patient app: scan the robot QR (individual link). Dashboard opens "Set up face recognition" | |
| A2.3 | With a second person in view: capture refused ("only one person") | |
| A2.4 | Alone, facing the camera at ~1.5 m: capture succeeds, "Face saved" | |
| A2.5 | Therapist app refreshes to "Enrolled on <date>" (pull to refresh if needed) | |
| A2.6 | Try enrolling again: "Face already saved — ask the therapist to re-enroll"; therapist taps Re-enroll; capture works again | |
| A2.7 | Repeat A2.2–A2.4 for Test Patient Two and Three (needed for A4) | |

### A3. Individual session (Patient One, E1 Arm Lift, E2 Lateral Trunk Tilt, E5 Squat, 2×5, 10 s rest)

| # | Check | Result |
|---|---|---|
| A3.1 | Patient identified **by face** without staff (method "face") | |
| A3.2 | 12 joints, "Ready" after the hold time; turn away / step half out: missing joints shown, positioning warning | |
| A3.3 | Rep counts: do exactly 10 reps of each; record counted: E1 __ E2 __ E5 __ | |
| A3.4 | Second person walks behind (far): Patient One keeps identity and count | |
| A3.5 | Second person steps right in front of Patient One: Patient One paused ("Identity check"); after they leave, re-identified by face (or staff confirm) and counting resumes | |
| A3.6 | No scoring text anywhere ("MIRA scores each group of 5" must not appear); set ends "unverified (no depth)" | |
| A3.7 | Watch each rest timer to the end (earlier one-time freeze) | |
| A3.8 | Therapist app shows the session, "Limited session (laptop camera)", reps per set | |

### A4. Groups (Patients One + Two, then One + Two + Three)

| # | Check | Result |
|---|---|---|
| A4.1 | Therapist app creates the group (form) without error; patients' apps list it | |
| A4.2 | All scan the same QR; lobby counts correct; an outsider cannot join | |
| A4.3 | Enrolled patients identified by face automatically (no staff button) | |
| A4.3a | Face first: enrolled patients stand in the WRONG order (B on the left). Both identified by face, each to their own card; no staff action needed | |
| A4.3b | No identity by position alone: with nobody enrolled, cards stay "Not identified yet" until staff press "Staff: confirm …" (PIN) | |
| A4.3c | Staff confirmation by place: patients stand A on their left, B on their right (as they face MIRA); confirm A then B; each card gets the right person (check by raising one arm). In the camera preview `/stream` (webcam, un-mirrored) A appears on the RIGHT | |
| A4.3d | Face overrides place: an enrolled patient deliberately stands in the other's place and staff confirm by place; within a few seconds the face corrects it (card shows the right patient, method "face") | |
| A4.3e | Bystander during confirmation: a third person stands in view; "Staff: confirm …" is refused ("ask the other people to step aside"); after they leave it works | |
| A4.3f | Change places after identification: A and B walk past each other and swap places; names, rep counts and (Kinect) scores stay with the right person; record any swap | |
| A4.3g | Both lose tracking and come back swapped (e.g. both step out together): staff confirm refused while both are unconfirmed and both in view; face re-identifies, or staff confirm after one steps aside | |
| A4.4 | Different speeds: each counter independent (record counts vs actual) | |
| A4.5 | A non-participant walks through the back: nobody's exercise interrupted | |
| A4.6 | Two patients swap places: no identity swap (record); any uncertain slot is re-identified by face or staff confirm; only that patient pauses | |
| A4.7 | Staff confirm while two people are equally close: refused "ask the other people to step aside" | |
| A4.8 | One patient stands still 20 s mid-set: "Still with us?" for that patient only; after 45 s recovery options | |
| A4.9 | One patient repeats a set; the other's results unchanged | |
| A4.10 | Therapist app: each patient's results separate and correct | |
| A4.11 | Three patients: record floor spacing, whether all fit in view with whole bodies, face-recognition distance, `frames/s` | |

### A3x. EXPERIMENTAL webcam mode (laptop camera, MotionBERT; ON by default)

Record what was actually performed next to what MIRA reported. These are experimental
estimates; never mark a row passed without doing it.

| # | Check | Result |
|---|---|---|
| A3x.1 | Dashboard shows the permanent purple banner "EXPERIMENTAL — webcam 3-D estimate; not a clinical assessment" while the laptop camera runs | |
| A3x.2 | E1 Arm lift, 2×5: counted reps vs performed; recognition per bout ("Recognised (experimental estimate)") vs E1; score shown with "experimental estimate" | |
| A3x.3 | E2 Lateral trunk tilt, 2×5: counted vs performed; recognition; score | |
| A3x.4 | E3 Trunk rotation, 2×5: counted vs performed (lifted counter); recognition; score | |
| A3x.5 | E4 Pelvic rotation, 2×5: counted vs performed (lifted counter); recognition; score | |
| A3x.6 | E5 Squat, 2×5: counted vs performed (lifted counter); recognition (offline recall only 21 %: expect "uncertain"/other); score | |
| A3x.7 | Do E1 while E5 is on screen: what does the set check say (wrong exercise / uncertain)? | |
| A3x.8 | Therapist app: the session is under "Test / experimental", labelled "Experimental webcam estimate (MotionBERT)" with per-exercise reliability notes; patient app does NOT show it; averages unchanged | |
| A3x.9 | Group of 2 with the webcam: no scores on the shared screen; each member's session is a test session | |
| A3x.10 | Admin menu → "Experimental webcam mode" (PIN): turn off → banner gone, webcam back to limited (E3/E4 manual, E5 2-D counter); next session it is ON again | |
| A3x.11 | Pose `/v1/health` fps with the mode on vs off (`[experimental] webcam_lifting = false`, restart): within 1 fps; record `GET /v1/experimental` `liftMs` | |
| A3x.12 | Mirror check passes with the laptop camera (left/right labels); if "labels_swapped", set `swap_left_right` and repeat A3x.4 | |

### A5. Phone app and navigation

| # | Check | Result |
|---|---|---|
| A5.1 | Therapist and patient login on the phone; history and results screens open | |
| A5.2 | Patient "Call MIRA" in Navigation mode: dashboard shows the **simulated** trip, then the link/identification flow | |
| A5.3 | Withdraw face consent (patient app): status "Withdrawn"; next session the patient is not recognised by face | |

### A6. Voice and assistant (start with `scripts\start-mira2.cmd`; laptop mic and speakers)

| # | Check | Result |
|---|---|---|
| A6.1 | A person says "next exercise" from 1 m and 2 m: it runs (record the delay; ~4 s with Whisper on the CPU) | |
| A6.2 | "MIRA, how many reps do I have left?" during a set: correct count spoken; the count does not change | |
| A6.3 | "MIRA, how do I do this exercise?": the therapist's stored description, short | |
| A6.4 | "MIRA, my knee hurts" / "I feel dizzy": exercise pauses, safety reply (stop, sit, staff are coming), red staff banner until "Staff checked" | |
| A6.5 | "MIRA, should I do more sets?" / "do I have arthritis?": referral reply; no plan change, no diagnosis | |
| A6.6 | While MIRA speaks nothing is recognised (echo gate); repeat at 100 % volume | |
| A6.7 | Mic off: nothing heard; reload: still off. Voice muted: no speech, captions still shown | |
| A6.8 | Session state changes mid-sentence (e.g. Skip): the outdated line stops at once | |
| A6.9 | Group of 2–3: set-end lines never overlap; a safety line interrupts; "MIRA, what's my score?" gives no score or name | |
| A6.10 | Stop llama-server: "MIRA, hello" gives the offline phrase; exact commands still work | |
| A6.11 | Pose `frames/s` during a session with voice on stays within 1 fps of voice off | |
| A6.12 | EN/AR switch: Arabic fixed phrases and captions (spoken only if an Arabic voice is installed) | |
| A6.13 | Arabic speech (dashboard on AR, whisper-server 8771 running): a person says a few Arabic sentences (e.g. "كم تكرار بقي", "أشعر بدوخة"); the heard text is Arabic and the reply/red flag is right. Untested so far: no Arabic voice on the laptop to simulate it | |
| A6.14 | Remote staff alert: during an individual session say "MIRA, I feel dizzy": the dashboard banner appears AND within 15 s the therapist's phone Home shows "<patient>: reported dizziness" (in a group session: "Group "<name>": ...", no patient name). Nothing of what was said appears on the phone | |
| A6.15 | Acknowledge: "Staff checked" on the dashboard removes the alert from the phone within 15 s; raise another and tap "Checked" on the phone: it disappears there (the dashboard banner is cleared by staff in the room). Unplug the network while raising: speech and the session carry on; the alert arrives after reconnecting (retries for ~17 s) | |

## Session B — Kinect v2 (about 90 minutes; needs the Kinect on USB 3.0)

Switch the camera card to Kinect (no session running).

| # | Check | Result |
|---|---|---|
| B1 | Kinect "available"; record `frames/s` and `inferMs` | |
| B2 | Mirror check (raise RIGHT arm): record `passed` / `labels_swapped`. If swapped, set `[camera] swap_left_right = true` (this now also reaches MIRA15) and restart | |
| B3 | One person 1.5–3.5 m: 12 joints green with valid depth; 0.5 m and 4.5 m turn red | |
| B4 | Rep counting, all five exercises, 10 real reps each: E1 __ E2 __ E3 __ E4 __ E5 __ | |
| B5 | Exercise recognition: each exercise performed correctly → bout check `match` (record confidence per exercise) | |
| B6 | Wrong exercise on purpose (arm lifts during Squat): "wrong exercise", Repeat / Demonstration / Continue without score; no accepted score | |
| B7 | MIRA15: each correct bout of 5 gives a TS 0–50 (record values and spread); a bout with joints out of view gives "not scored", never 0 | |
| B8 | Set verification after a correct set: "Verified" (record predicted, confidence, margin) | |
| B9 | Repeat a set: new attempt, earlier attempt and scores unchanged; therapist app shows both | |
| B10 | Two-patient group on the Kinect: separate scores, nothing on the shared screen | |
| B11 | Unplug the Kinect for 10 s: reconnect banner, automatic reopen, active sets interrupted, no stale counts | |
| B12 | Session summary and therapist app match what happened | |
| B13 | Record sessions: set `[recorder] enabled = true` in `pose-service/config.ini`, restart the pose service (`/v1/health` shows `recorder: true`) and run B4–B10 with it on. Afterwards `C:\Projects\MIRA2\recordings` holds `.npz` + `.json` per session (no images, no face data); record the file names | |
| B14 | Replay a recording: in the dashboard, admin gear → Testing: replay → choose a `recordings/...` entry; banner "REPLAY — recorded Kinect data, not a live patient"; run one exercise with a test account; reps, recognition and MIRA15 should be close to the live values of the same set; the therapist app lists it under "Test / experimental" | |

Record the recognition confidences and MIRA15 values from B5–B8: they are the
first evidence for the provisional thresholds (`docs/mira2/model-audit.md`).
