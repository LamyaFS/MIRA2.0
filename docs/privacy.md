# MIRA — Privacy

## Project Context

MIRA is a **university research/capstone prototype**. It is not a commercial product or a certified medical device, and it is not deployed with real patients.

**This project does not claim compliance with HIPAA, GDPR, the UAE Personal Data Protection Law (PDPL), or any other legal or regulatory framework.** If MIRA were ever deployed with real patients, the applicable legal, regulatory and institutional requirements would need a formal review before any real data is collected.

## Demo Data and Test Participants

- Development and testing use **synthetic demo accounts** (`@example.com`, for example "Ahmed Demo"). They are clearly fictional and not derived from real individuals.
- For the live robot tests, a small number of **test participants** (fellow students, not patients) have their own accounts. Their data is limited to what the system stores for any patient (see below): name, email, exercise sessions and AI movement estimates. A patient account requires a condition type; for test participants this should be a placeholder, not their real condition.
- **Test participants take part only with their consent**, given before their account is created.
- **Test participants' accounts and data will be deleted after the project ends.** This is done by an administrator (see "Retention and deletion").
- **Real patient or participant information must never be committed to Git**, or placed in seed files, screenshots, test fixtures, issue trackers or documentation.

## Sensitivity of Medical and Rehabilitation Data

Medical, physiotherapy and rehabilitation information (diagnoses, exercise performance, movement-quality scores, progress notes) is **sensitive personal data**. MIRA treats it as sensitive by default and protects it as described in [security.md](security.md).

## What MIRA Stores, and Who Can See It

All stored data lives in Supabase (Auth and Postgres). Every table has Row Level Security, and signed-out users can read nothing.

| Where | Data | Who can see it |
|---|---|---|
| Supabase Auth (`auth.users`) | email, password hash (managed by Supabase), sign-in times | Supabase only; the apps never read other users' emails |
| `profiles` | full name, avatar URL, role, onboarding status | the user. Therapists see their linked patients' names only through `get_my_active_patients()`. |
| `patients` | patient code, condition type, creating therapist | the patient; actively linked therapists |
| `therapist_patients` | which therapist treats which patient, with dates | the therapist |
| `assignments` | prescriptions: exercise, sets, repetitions, rest, instructions | the patient (active prescriptions); linked therapists |
| `rehab_sessions`, `session_exercises` | exercise sessions: times, completion, the dose at the time | the patient; linked therapists |
| `scores`, `feedback` | movement scores and automated feedback | the patient; linked therapists |
| `bout_scores` | the AI movement-quality estimate per bout of 5 repetitions, or why a bout wasn't scored | linked therapists; **the patient, for their own sessions only** (the session report in the patient app, which shows the score out of 50 and never PO/CF or the model hash). Written only by the robot for its own session, and immutable. |
| `therapist_notes` | free-text clinical notes | linked therapists only, never the patient |
| `devices`, `device_patient_links` | which robot is linked to which patient | nobody directly; only trusted server functions |
| `session_pairings`, `pairing_attempts`, `robot_link_requests`, `robot_link_attempts` | keyed hashes (HMAC) of pairing codes and QR tokens, and attempt counts; never the codes themselves | nobody directly. Robot-link rows are deleted after 10 minutes. |

## Camera Data Never Leaves the Robot

The robot's computer runs the pose service locally (`pose-service/`):

- **Camera and depth frames and body keypoints are processed in memory only.** The pose service keeps the last few minutes of keypoints in a memory buffer (`FrameBuffer`, `pose_service/scoring.py`). It writes no images, video or coordinates to disk. Its own code makes no outbound network calls, and YOLO runs from a local, hash-pinned file with Ultralytics' offline settings (`pose_service/kinect_yolo.py`).
- **The pose service listens only on `127.0.0.1`** and answers only the kiosk running on the same robot (`pose_service/server.py`).
- **Only numbers are sent to Supabase:** for each bout of 5 repetitions, either the MIRA15 score (a total out of 50, with a low-confidence flag) and the model's SHA-256, or the reason it wasn't scored, with the detected exercise code when another exercise was recognised (`kiosk/src/monitoring/boutSave.ts`, `boutScoreBody`).
- **The phone camera** is used only to scan the robot's QR code while the link screen is open. Nothing is recorded or saved, and the app doesn't request the microphone (`mobile/app/patient/link-robot.tsx`, `mobile/app.json`).

Any future feature that stores images or video would need explicit justification, explicit consent, strict access controls and a defined retention period.

## Face Recognition

- Optional, and only with **recorded consent**. Without it, a patient signs in with the QR code and staff confirm who is standing where.
- The face is captured at MIRA, never by the phone. **No picture is stored:** only a numeric template, encrypted in the Edge Function (AES-256-GCM) before it is saved (`patient_face_enrollments`, no client access at all).
- It is decrypted only for the robot's current participants, and never logged.
- The patient or the therapist can **withdraw** at any time; the template is then deleted. An audit trail records who consented, stored or withdrew, without biometric data.

## Robot: Microphone, Spoken Scores and Local Files

**Microphone (voice commands).**
- Speech recognition (Vosk) runs **on the robot, offline**. Audio is processed in memory; it is **never written to disk** and never leaves the robot.
- Only phrases from a fixed command list (`kiosk/src/voice/phrases.json`) trigger anything.
- While serving, the voice log records **how many words** were heard and the confidence, **never what was said**. The latest recognised phrases are kept in memory and readable only on the robot's loopback (the kiosk). The manual microphone test (`python -m mira_voice test`) prints what it heard to the terminal, by design.
- Whisper (a second, local recogniser for unclear speech) starts only together with the assistant.

**Assistant.** It runs locally (whisper.cpp and a local language model, loopback only). Its own log has only the length and category of each turn. Conversation memory is in RAM, at most 10 minutes. *Unverified:* whether the whisper.cpp and llama.cpp servers' own logs in `logs/` contain transcripts or prompts; check before using the assistant with participants.

**Staff alerts.** When a patient reports pain or dizziness, only a fixed kind (pain / dizziness / discomfort / other), the session and the time are saved, never the words.

**Spoken scores.** After each bout of 5 repetitions MIRA says the AI estimate out loud (for example *"You scored 37 out of 50…"*, or *"About 21 out of 50. That's a rough estimate…"*). **Anyone in the room can hear it.** Test participants should know this before a session. The numbers are not shown on the patient's screen.

**Local files** (not in the database, not in Git):

| File | Contents | Note |
|---|---|---|
| `[mira15] results_file` (off by default) | One line per scored bout: time, exercise, score, spread, validity, frame count | No names or ids, but the times can be matched to a session. Delete it after each test day. |
| `logs/` (start script) | Service status and errors; word counts for voice | No audio and no images. See the unverified note above for the assistant's servers. |

**In the database**, bout scores (TS, low-confidence flag, model kind and hash) are readable by the patient's actively linked therapists and by the patient for their own sessions (migration `20261206120000`); other patients and robots can't read them. The patient app shows only the score out of 50, "rough estimate" and the not-scored reason.

## Linking a Robot to a Patient (QR)

- The robot shows a QR code containing a random 256-bit token, valid for 60 seconds. The server stores only an HMAC of the token (`supabase/functions/_shared/pairing.ts`, `robotLinkPayload.ts`).
- The patient scans it in the app. The server links that robot to the signed-in patient and confirms before moving a robot from another patient.
- Between sessions, the robot's screen shows **no patient name** (`kiosk/src/components/RobotIdleView.tsx`). The patient's name appears on the robot only during their own session.

## Collect Only What Is Necessary

- Each stored field has a purpose tied to a project function.
- Derived measurements (repetition counts, movement-quality estimates) are stored instead of raw data.
- Data that is no longer needed should be deleted.

## Retention and Deletion (future work)

Today, apart from the robot-link rows above, **data is kept until an administrator deletes it**. There's no automatic retention period, and no in-app way for a patient to export or delete their data. Removing a patient from a therapist ends the relationship but keeps the account and history.

Planned before any wider use:

- **A retention period** for each kind of data.
- **An administrator procedure to delete or export one person's data**, including the immutable AI-output tables (`scores`, `bout_scores`), which can only be removed through a controlled administrator path.
- **Deletion of the test participants' accounts and data after the project.**

## Before Any Real Patient Data

At minimum, the project would require:

- **Informed consent** from each participant, explaining what is collected and why.
- **Institutional and/or ethical approval**, for example from a university research ethics board.
- **A defined data retention policy** (see above).
- **A review** of applicable legal and regulatory requirements.
- **A way for participants to withdraw** and have their data removed.
- **A separate Supabase project** for real data, apart from the demo and test project.

## Transparency

Users should eventually be able to understand:

- **What** data MIRA collects about them, and **why**;
- **Who** can access it (for example, only their linked therapist);
- **How long** it is kept;
- **How** to request access to or deletion of their data.

A user-facing privacy notice is planned before any real users are involved.
