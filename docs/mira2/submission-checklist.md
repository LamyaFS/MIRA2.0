# MIRA 2.0 — essential physical check for submission

A short version of [physical-testing-checklist.md](physical-testing-checklist.md)
(IDs in brackets refer to it). It covers only what the submission needs. Do not mark
a row as passed unless you actually performed it; write "not done" otherwise.

**Who and what:** you + 1 other person, the laptop (webcam, mic, speakers), one phone
with the Expo app. About **35 minutes** for Part 1; Part 2 (Kinect) about **20 minutes**,
only if the Kinect is available.

**Start:** `scripts\start-mira2.cmd` → open http://127.0.0.1:5173 (kiosk account).
Phone: `cd mobile; npx expo start -c`. Accounts: `INSTALL.md`. **Stop:** `scripts\stop-mira2.cmd`.

## Part 1 — laptop camera (about 35 min)

| # | Check | Result |
|---|---|---|
| 1 | Start script prints every service "healthy"; dashboard shows the purple "EXPERIMENTAL — webcam 3-D estimate" banner [A1.1, A3x.1] | |
| 2 | Cover the lens 5 s, then uncover: joints clear, camera comes back by itself [A1.3] | |
| 3 | Face enrollment: Patient One (seeded Patient A, or a test patient you created) scans the robot QR with the phone, "Set up face recognition", capture alone → "Face saved"; therapist app shows "Enrolled" [A2.2–A2.5] | |
| 4 | Individual session (Patient One, E1 Arm Lift 2×5): identified **by face** without staff [A3.1] | |
| 5 | Do exactly 10 reps; record counted: __ [A3.3] | |
| 6 | **Freeze fix:** during the rest, switch to another window for ~10 s and back. The rest timer keeps running and the screen stays on the exercise (no "Starting…", no jump back to the plan) [A3.7] | |
| 7 | Results screen shows "Up next: <next exercise>" (if the plan has another exercise) | |
| 8 | Score text says "experimental estimate"; **MIRA does not speak a score number** [A3x.2] | |
| 9 | Therapist app: the session is under "Test / experimental", not in the patient's normal results [A3x.8] | |
| 10 | Second person steps right in front of Patient One: "Identity check" pause, then re-identified [A3.5] | |
| 11 | Voice: "next exercise" spoken from 1 m works; "MIRA, how many reps do I have left?" answers correctly [A6.1, A6.2] | |
| 12 | "MIRA, I feel dizzy": exercise pauses, safety reply, red staff banner; therapist phone shows the alert within 15 s; "Staff checked" clears it [A6.4, A6.14, A6.15] | |
| 13 | Group of 2 (Patient One enrolled + Patient Two; seed group "Morning pair"): both join with the same QR; One identified by face; Two by "Staff: confirm" (PIN) [A4.2, A4.3, A4.3c] | |
| 14 | The two swap places after identification: names and counts stay with the right person [A4.3f] | |
| 15 | In the group, "MIRA, my knee hurts": therapist phone alert names the group **and lists both patients with their letters** ("MIRA cannot tell who spoke") | |
| 16 | Stop script, then start script again: everything healthy again | |

## Part 2 — Kinect v2 (about 20 min, optional; Kinect on USB 3.0)

Kinect configuration is unchanged (512×424 registered input, 8-model MIRA15
ensemble) until these rows pass.

| # | Check | Result |
|---|---|---|
| K1 | Select the Kinect: "available"; record `frames/s` [B1] | |
| K2 | Mirror check (raise RIGHT arm): `passed` or `labels_swapped` (if swapped, set `[camera] swap_left_right = true`) [B2] | |
| K3 | E1 Arm Lift 10 reps: counted __; bout check `match`; MIRA15 score 0–50 per bout of 5 (record) [B4, B5, B7] | |
| K4 | Arm lifts while E5 Squat is on screen: "wrong exercise", no accepted score [B6] | |
| K5 | Therapist app: the Kinect session is a normal (non-test) session with the scores [B12] | |

## What the results mean

* Rows performed and passed here are **physically validated** for the submission.
* Anything not run stays as **offline-tested** (automated tests, KIMORE replay) or
  **simulated** (development simulation with synthetic people), and webcam scoring
  remains **experimental** whatever the result. None of it is clinically validated.
