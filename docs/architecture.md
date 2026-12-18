# MIRA 2.0 — architecture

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

## Principles

* **One live camera.** Enrollment, recognition, individual and group sessions, tracking,
  visibility, counting, recognition and scoring all read the Kinect. While it is missing,
  the dashboard shows "Kinect not connected" and starts no live exercise; the pose service
  reconnects by itself. The database accepts new live attempts from `kinect_v2` only.
* **Local AI.** Every model runs on the robot's computer. Frames stay in memory. Only
  counts, outcomes and scores leave the pose service, plus the encrypted face template
  with consent.
* **Testing tools are kept apart.** KIMORE replay (the real models on recorded Kinect data,
  stored as test sessions that patients never see) and the development simulation
  (synthetic people, its own ports, never in the production build).
* **Navigation is simulated.** The request, the states and the screens are real; the robot
  does not move.

## Responsibilities

| Part | Does | Does not |
|---|---|---|
| Pose service | Camera, tracking, identity, counting, recognition, scoring | Talk to the database or the internet |
| Dashboard | Session flow, screens, speech, saving results through Edge Functions | Read or write tables directly |
| Edge Functions and SQL | Check the caller, validate every field, change sessions and results | Trust values from a client about identity or role |
| Mobile app | Therapist and patient tasks, under the user's own sign-in | Capture faces or score exercises |
| Voice and assistant | Speech to text, safety rules, short replies and commands | Diagnose, change a prescription, use a cloud service |

## Authorization

The mobile app and the dashboard use the same Supabase project with different rights:

| Concern | Mobile app | Dashboard (kiosk) |
|---|---|---|
| Account | A patient or therapist on a personal device | The robot's own kiosk account |
| Data | Patient: own records. Therapist: linked patients only | Only the current lobby or session, through trusted functions |

* Authorization is enforced by Supabase Auth, database grants and RLS, not by the client.
* Clients use the **publishable key** only (`EXPO_PUBLIC_SUPABASE_*`, `VITE_SUPABASE_*`).
  Secret keys bypass RLS and exist only in the Edge Functions' server environment.

## Details

[Interface contract](mira2/CONTRACT.md) ·
[Pose service](mira2/pose-service.md) ·
[Dashboard](mira2/dashboard.md) ·
[Mobile app](mira2/mobile.md) ·
[Database and Edge Functions](mira2/database.md) ·
[Voice and assistant](mira2/voice-assistant.md) ·
[Security](security.md) · [Privacy](privacy.md)
