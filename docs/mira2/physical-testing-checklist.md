# MIRA 2.0 — consolidated physical testing (Kinect v2)

The Kinect v2 is the only supported live camera, so every row needs it. **No row has
been performed yet.** Record every row as **Pass / Fail / Not tested** with the date,
the people present and the numbers measured. A row counts as physically tested only
after it was done with the real Kinect and real people. KIMORE replay and the
development simulation never count. Nothing here is clinical validation. Use only the
local test accounts (`INSTALL.md` → Demo accounts).

**Who:** you (staff), 2 more people (Patients B and C), a phone with Expo Go.
**Setup:** Kinect for Windows SDK 2.0 installed; Kinect on its power adapter and a
USB 3.0 port; laptop on mains power; patients lit from the front. Check the Kinect with
the SDK's Kinect Configuration Verifier, close every other program that uses it, then
start the stack (`scripts\start-mira2.cmd`). Allow about 3 hours, in two sessions.

## Session 1 — the Kinect itself

### K1. Connection and recovery (staff only)

| # | Check | Result |
|---|---|---|
| K1.1 | Start the stack with the Kinect **unplugged**: home shows "Kinect not connected" with the instruction to plug it in; Individual, Group and Navigation cannot be opened; no camera choice is offered | |
| K1.2 | Plug the Kinect in: within about 10 s the card says "Connected" and the buttons work, without a restart | |
| K1.3 | Pose log and `/v1/health`: record `fps` and `inferMs`; `/v1/cameras`: `state: running`, `cameraLive: true` | |
| K1.4 | Open a session plan, unplug the Kinect: the message appears and Start is disabled; plug it in: Start works again | |
| K1.5 | Unplug it **during** a set for 10 s: reconnect banner, the set is interrupted, no stale joints or counts; after it returns, the set can be repeated | |
| K1.6 | Leave the system idle for 60 min, then record `fps` again | |

### K2. Geometry and joint visibility (one person)

| # | Check | Result |
|---|---|---|
| K2.1 | Mirror check (raise the RIGHT arm): record `passed` / `labels_swapped`. If swapped, set `[camera] swap_left_right = true` (this also reaches MIRA15) and restart | |
| K2.2 | Stand at 1.5–3.5 m: 12 joints green with valid depth, then "Ready" after the hold time | |
| K2.3 | At 0.5 m and 4.5 m, and with the legs out of view: the missing joints turn red, a positioning hint appears, never "Ready" | |
| K2.4 | Turn sideways / step half out of view: joints are lost and recovered correctly | |

### K3. Repetitions, recognition and scoring (one person, all five exercises)

| # | Check | Result |
|---|---|---|
| K3.1 | 10 real repetitions of each; record counted: E1 __ E2 __ E3 __ E4 __ E5 __ | |
| K3.2 | Each exercise done correctly: bout check `match`; record the confidence per exercise | |
| K3.3 | Wrong exercise on purpose (arm lifts during Squat): "wrong exercise", then Repeat / Demonstration / Continue without score; no accepted score | |
| K3.4 | Set verification after a correct set: "Verified"; record predicted exercise, confidence and margin | |
| K3.5 | MIRA15: each correct bout of 5 gives a score 0–50 (record values and spread); a bout with joints out of view is "not scored", never 0 | |
| K3.6 | Repeat a set: new attempt, earlier attempt and scores unchanged; the therapist app shows both | |

Record the confidences and scores: they are the first evidence for the provisional
thresholds (`docs/mira2/model-audit.md`).

### K4. Recorder and replay

| # | Check | Result |
|---|---|---|
| K4.1 | Set `[recorder] enabled = true`, restart (`/v1/health`: `recorder: true`) and repeat K3 with it on. `recordings\` then holds `.npz` + `.json` per session, with no images and no face data | |
| K4.2 | Admin gear → Testing: replay → a `recordings/...` entry, with a test account: repetitions, recognition and scores are close to the live values. The session is listed under "Test sessions" in the therapist app and is not visible to the patient | |
| K4.3 | "Back to Kinect" returns to the live Kinect and the replay banner disappears | |

## Session 2 — people and workflows

### P1. Face enrollment

| # | Check | Result |
|---|---|---|
| P1.1 | Therapist app: the patient shows "Consent recorded – enroll at MIRA" | |
| P1.2 | Patient app: scan the robot QR (individual link); the dashboard opens "Set up face recognition" | |
| P1.3 | With a second person in view: capture refused ("only one person") | |
| P1.4 | Alone at about 1.5 m: capture succeeds, "Face saved"; the therapist app shows "Enrolled on <date>" | |
| P1.5 | Enrolling again is refused until the therapist taps Re-enroll | |
| P1.6 | Repeat for the second and third patient; record the distance at which faces are still recognised | |
| P1.7 | Withdraw consent (patient app): status "Withdrawn"; the patient is no longer recognised | |

### P2. Individual session (E1, E2, E5, 2×5, 10 s rest)

| # | Check | Result |
|---|---|---|
| P2.1 | Patient identified **by face** without staff | |
| P2.2 | A second person walks behind: identity and count are kept | |
| P2.3 | A second person steps in front: "Identity check" pause, then re-identified by face (or staff) and counting resumes | |
| P2.4 | Watch each rest timer to the end; switch to another window for 10 s during one rest: it keeps running | |
| P2.5 | Results screen shows "Up next"; the session summary and therapist app match what happened | |

### P3. Groups (two, then three patients)

| # | Check | Result |
|---|---|---|
| P3.1 | Therapist creates the group; everyone scans the same QR; lobby counts are correct; an outsider cannot join | |
| P3.2 | Enrolled patients standing in the WRONG order are still identified by face, each to their own card | |
| P3.3 | With nobody enrolled, cards stay "Not identified yet" until staff confirm (PIN). Standing A on their left, B on their right, each card gets the right person. Record whether the preview (`/stream`) shows A on the right | |
| P3.4 | Staff confirm the wrong person by place: the face corrects it within seconds | |
| P3.5 | Staff confirmation with a bystander in view, or with two people equally close, is refused | |
| P3.6 | Two patients swap places: names, counts and scores stay with the right person (record any swap) | |
| P3.7 | Both leave and come back swapped: no identity is guessed; they are re-identified by face or by staff one at a time | |
| P3.8 | Different speeds: independent counters (record counted vs actual) and separate scores; no scores on the shared screen | |
| P3.9 | A non-participant walks through the back: nobody is interrupted | |
| P3.10 | One patient stands still for 20 s mid-set: "Still with us?" for that patient only; after 45 s recovery options | |
| P3.11 | One patient repeats a set: the other's results are unchanged; the therapist app shows separate, correct results | |
| P3.12 | Three patients: record floor spacing, whether all whole bodies fit in view, and `fps` | |

### P4. Phone app and navigation

| # | Check | Result |
|---|---|---|
| P4.1 | Therapist and patient sign-in on the phone; history and results screens open | |
| P4.2 | "Call MIRA": the dashboard shows the **simulated** trip, then linking and identification. The robot does not move | |

### P5. Voice and assistant (laptop microphone and speakers)

| # | Check | Result |
|---|---|---|
| P5.1 | "Next exercise" from 1 m and 2 m works (record the delay) | |
| P5.2 | "MIRA, how many reps do I have left?": correct count; the count does not change | |
| P5.3 | "MIRA, how do I do this exercise?": the therapist's stored description, short | |
| P5.4 | "MIRA, my knee hurts" / "I feel dizzy": the exercise pauses, safety reply, red staff banner until "Staff checked" | |
| P5.5 | "MIRA, should I do more sets?" / "do I have arthritis?": referral reply; no plan change, no diagnosis | |
| P5.6 | While MIRA speaks nothing is recognised, also at 100 % volume | |
| P5.7 | Mic off: nothing heard, also after a reload. Voice muted: captions still shown | |
| P5.8 | The state changes mid-sentence (e.g. Skip): the outdated line stops at once | |
| P5.9 | Group: set-end lines never overlap; a safety line interrupts; "MIRA, what's my score?" gives no score or name | |
| P5.10 | Stop llama-server: "MIRA, hello" gives the offline phrase; exact commands still work | |
| P5.11 | `fps` with voice on stays within 1 of voice off | |
| P5.12 | EN/AR switch: Arabic phrases and captions; a person speaks a few Arabic sentences (e.g. "كم تكرار بقي", "أشعر بدوخة") and the reply or red flag is right | |
| P5.13 | Staff alert: "MIRA, I feel dizzy" shows on the therapist's phone within 15 s (in a group it names the group and lists both patients); nothing of what was said appears there | |
| P5.14 | "Staff checked" on the dashboard, or "Checked" on the phone, removes the phone alert; with the network unplugged the session carries on and the alert arrives after reconnecting | |
