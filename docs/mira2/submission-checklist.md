# MIRA 2.0 — essential physical check (Kinect v2)

A short version of [physical-testing-checklist.md](physical-testing-checklist.md)
(IDs in brackets refer to it). **No row has been performed yet.** Do not mark a row as
passed unless you actually performed it; write "not done" otherwise.

**Who and what:** you + 1 other person, a Kinect v2 (power adapter, USB 3.0 port, Kinect
for Windows SDK 2.0), the laptop's microphone and speakers, one phone with the Expo app.
About **60 minutes**. The Kinect is the only supported live camera; without it MIRA
shows "Kinect not connected" and starts no rehabilitation.

**Start:** `scripts\start-mira2.cmd` → open http://127.0.0.1:5173 (kiosk account).
Phone: `cd mobile; npx expo start -c`. Accounts: `INSTALL.md`. **Stop:** `scripts\stop-mira2.cmd`.

| # | Check | Result |
|---|---|---|
| 1 | Start with the Kinect unplugged: every service "healthy", the dashboard says "Kinect not connected" and no session can be opened [K1.1] | |
| 2 | Plug it in: "Connected" by itself; record `fps` [K1.2, K1.3] | |
| 3 | Mirror check (raise the RIGHT arm): `passed` or `labels_swapped` (if swapped, set `[camera] swap_left_right = true`) [K2.1] | |
| 4 | 12 joints green at 1.5–3.5 m, then "Ready"; legs out of view: not "Ready" [K2.2, K2.3] | |
| 5 | Face enrollment: the patient scans the robot QR, captures alone → "Face saved"; therapist app shows "Enrolled" [P1.2–P1.4] | |
| 6 | Individual session (E1 Arm Lift, 2×5): identified **by face** without staff [P2.1] | |
| 7 | Do exactly 10 repetitions; record counted: __ [K3.1] | |
| 8 | Exercise check `match`, set "Verified", MIRA15 score 0–50 per bout of 5 (record) [K3.2, K3.4, K3.5] | |
| 9 | Arm lifts while E5 Squat is on screen: "wrong exercise", no accepted score [K3.3] | |
| 10 | During a rest, switch to another window for 10 s and back: the timer keeps running and the screen stays on the exercise [P2.4] | |
| 11 | Unplug the Kinect during a set for 10 s: banner, set interrupted, automatic reconnection [K1.5] | |
| 12 | A second person steps in front of the patient: "Identity check" pause, then re-identified [P2.3] | |
| 13 | Voice: "next exercise" from 1 m works; "MIRA, how many reps do I have left?" answers correctly [P5.1, P5.2] | |
| 14 | "MIRA, I feel dizzy": pause, safety reply, staff banner, phone alert within 15 s; "Staff checked" clears it [P5.4, P5.13, P5.14] | |
| 15 | Group of 2 (seed group "Morning pair"): both join with the same QR; the enrolled patient is identified by face, the other by "Staff: confirm" (PIN) [P3.1–P3.3] | |
| 16 | The two swap places: names, counts and scores stay with the right person [P3.6] | |
| 17 | Therapist app: the sessions are normal (non-test) sessions with the right scores per patient [P2.5, P3.11] | |
| 18 | Stop script, then start script again: everything healthy again | |

## What the results mean

* Rows performed and passed here are **physically validated** for the submission.
* Anything not run stays **offline-tested** (automated tests, KIMORE replay) or
  **simulated** (development simulation with synthetic people). None of it is
  clinically validated.
