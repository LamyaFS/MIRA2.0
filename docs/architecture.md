# MIRA — Planned Architecture

> Status: **Phase 0 — planning only.** Nothing described here is implemented yet.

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
