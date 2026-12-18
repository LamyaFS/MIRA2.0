# MIRA — Architecture

## MIRA 2.0 as built

```
Kinect v2 (the only live camera: HD colour + depth)
   |
pose-service (Python, 127.0.0.1:8766)
   |- registered 512x424 colour + depth -> YOLO11s-pose + ByteTrack -> 12 joints in 3-D
   |- HD colour -> YuNet + SFace: face enrollment and recognition
   |- per patient (slots A/B/C): joint visibility, repetition counting,
   |  ST-GCN exercise recognition, set verification, MIRA15 scoring (8-model ensemble)
   v
dashboard (kiosk/, React) <---> Supabase (Auth, Postgres + RLS, Edge Functions) <---> mobile app (Expo)
   ^
voice-service + assistant-service (Vosk, whisper.cpp, llama.cpp; all local)
```

* **One live camera.** Enrollment, recognition, individual and group sessions, tracking,
  visibility, counting, recognition and scoring all read the Kinect. While it is missing,
  the dashboard shows "Kinect not connected" and starts no live exercise; the pose service
  reconnects by itself. The database accepts new live attempts from `kinect_v2` only.
* **Testing tools, kept apart.** KIMORE replay (real models on recorded Kinect data,
  stored as test sessions that patients never see) and the development simulation
  (synthetic people, its own ports, never in the production build).
* **Privacy.** Frames stay in memory. Only counts, outcomes and scores leave the pose
  service, plus the encrypted face template with consent.
* Details: [mira2/pose-service.md](mira2/pose-service.md),
  [mira2/dashboard.md](mira2/dashboard.md), [mira2/database.md](mira2/database.md),
  [mira2/CONTRACT.md](mira2/CONTRACT.md), [mira2/voice-assistant.md](mira2/voice-assistant.md).

The rest of this page is the original plan, kept for its design principles.

# Original plan (Phase 0)

> Written before implementation.

## High-Level Overview

```
           MIRA Mobile App
          Patient / Therapist
                  |
                  |
              Supabase
        Auth / Database / Realtime
             /          \
            /            \
      Mobile App      Robot Kiosk
                          |
                          |
                    AI / ROS2 later
```

## Components

### Mobile App (`mobile/`)
- Expo React Native app written in TypeScript.
- Used by **patients** (view assigned exercises, track their own progress) and **therapists** (monitor assigned patients, manage exercise plans).

### Robot Kiosk (`kiosk/`)
- React TypeScript web app displayed on the MIRA robot's screen.
- Guides a patient through an exercise session and records session results.
- Runs on a **shared physical device**, so it must be treated as a less-trusted environment.

### Supabase Backend (`supabase/`)
- **Auth** — user sign-in and session management.
- **Database (Postgres)** — patient, therapist, assignment, exercise, and session data, protected by Row Level Security.
- **Realtime** — live updates (e.g. session progress) between kiosk and mobile.
- Migrations, RLS policies, synthetic seed data, and policy tests live in this folder.

### Shared Code (`shared/`)
- TypeScript types and constants used by both mobile and kiosk, keeping data models and validation consistent.

### AI / ROS2 (later phase)
- Pose estimation and robot control, likely on an edge device (e.g. NVIDIA Jetson) with ROS2.
- Processes camera input locally and sends **only derived metrics** to the backend. Raw video is not stored by default.

## Shared Backend, Separate Authorization Responsibilities

Both the mobile app and the kiosk connect to the **same Supabase project**, but each has different authorization responsibilities:

| Concern                   | Mobile App                                          | Robot Kiosk                                                     |
|---------------------------|-----------------------------------------------------|-----------------------------------------------------------------|
| Users                     | Individual patients and therapists on personal devices | Patients using a shared device in a clinic/lab setting          |
| Data scope                | Patient: own records. Therapist: assigned patients only | Only the data needed for the current exercise session          |
| Session lifetime          | Normal persistent sessions (securely stored)       | Short sessions, auto-expire on inactivity, cleared after each use |
| Typical operations        | Read history, view plans, therapist review         | Display the current exercise, write session results            |

Key principles:

- **Authorization is enforced by Supabase Auth, database grants, and RLS**, not by the client.
- The kiosk must not be able to browse or list patient data beyond the active session.
- Any privileged operation (e.g. therapist-patient assignment) goes through a controlled server-side path.

## Supabase API Keys

| Component | Key | Variables |
|---|---|---|
| Mobile App (Expo) | **Publishable key** + user session | `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` |
| Robot Kiosk (Vite) | **Publishable key** + user session | `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` |
| Trusted backend (e.g. Edge Functions), only if ever required | **Secret key** | Server-side secret store only, never in a client `.env` |

- The publishable key is client-safe: it is a public identifier, and data is protected by Auth, grants, and RLS.
- A secret key bypasses RLS. It is used only by trusted backend components, and only if one is ever required.
- **No secret key or service-role access may ever appear in the Expo or Vite clients.**
- `anon` and `service_role` are **legacy** Supabase key types. New MIRA client code uses publishable keys, and new trusted backend code uses secret keys.

See [security.md](security.md) and [privacy.md](privacy.md) for the full requirements.
