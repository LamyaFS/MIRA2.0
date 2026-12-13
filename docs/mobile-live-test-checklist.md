# MIRA — Mobile Live Test Checklist (Phase 2E)

Manual checks for the patient and therapist apps in Expo Go against the hosted
development project. Synthetic demo accounts only; passwords come from
`scripts/seed.env` and are never written here.

| Account | Email | Role |
| --- | --- | --- |
| Dr. Sara Demo | `mira.therapist.demo@example.com` | Therapist |
| Ahmed Demo | `mira.patient.demo@example.com` | Patient (lower back pain) |

## Before you start

1. The hosted project must have every migration and Edge Function deployed,
   including `20261002101500_remove_patient_relationship.sql` and
   `remove-patient`. If **Remove Patient** shows "Something went wrong", the
   function is not deployed.
2. Start the app: `cd mobile && npx expo start -c`, then open it in Expo Go.
3. **Do not pair Ahmed's session with the kiosk during these tests.** A paired
   session becomes *Active*, and nothing can complete or cancel an active
   session until the kiosk phase. Ahmed would then be unable to start a new
   session, and Sara would be unable to remove him, until it is reset in SQL.
4. Tests 11 (Remove relationship) and P11 (Change password) change account
   state. Use a synthetic patient created in T4 for Remove, and note any
   password you set.

## Therapist — Dr. Sara Demo

| # | Step | Expected result |
| --- | --- | --- |
| T1 | Sign in. | MIRA opening screen (~2 s), then therapist Home. No login screen remains in the back stack. |
| T2 | Open **Profile**. | Avatar shows **SD**; Therapist badge; Active Patients and Completed Sessions match reality; sections Personal / Support; Sign Out separate; `MIRA v1.0.0` footer. Help, About and Privacy open and go back. |
| T3 | Open **Patients**. | Ahmed Demo listed with patient code and condition. Search by name and by code works. |
| T4 | **Add Patient** with a synthetic name and an email you control (e.g. a `+alias` address). | Success screen shows patient code and a temporary password once. **Copy** copies it; nothing is copied without tapping Copy. Done → back to Patients; the new patient is listed. Submitting twice quickly creates only one patient. |
| T5 | Open Ahmed → **Assign Exercise** (choose one he doesn't have). | Back on Patient Detail the new prescription is listed immediately. Assigning the same exercise again shows "already has an active prescription". |
| T6 | **Edit** that prescription (change sets). | Detail shows the new values; **Show past prescriptions** lists the old version. Saving without changes shows "has not changed". |
| T7 | **Deactivate** it and confirm. | It moves to past prescriptions; button shows "Working…" while saving. |
| T8 | **Add Note**. | Note appears under Therapist Notes on return. |
| T9 | **Edit** the note. | Updated text shown on return. |
| T10 | **Sessions** tab → open a session. | Status, exercises, prescribed sets × reps; scores/feedback only if present. Switching tabs and back shows current data. |
| T11 | Open the synthetic patient from T4 → **Remove Patient** → confirm. | Back on Patients with "Patient removed from your active list."; the patient is gone from Patients and Home. (A patient with a pending session shows the open-session message instead.) |
| T12 | Profile → **Sign Out** → Cancel, then Sign Out → Sign Out. | Cancel keeps you signed in; confirming returns to Login. |

## Patient — Ahmed Demo

| # | Step | Expected result |
| --- | --- | --- |
| P1 | Sign in. | Opening screen, then patient Home with greeting "Ahmed". |
| P2 | **Home**. | Exercise plan preview, progress tiles, recent sessions — all real data. |
| P3 | **Exercises**. | Active prescriptions with images (E1 Arm Lift … E5 Squat), not cropped. A prescription deactivated in T7 is gone (switch tabs to refresh). |
| P4 | Open an exercise. | Large image, description, how-to, prescribed sets × reps, therapist instructions. |
| P5 | **Start Session** (tap twice quickly). | One session only: "Your session is ready", status *Not started*, the exercise list, "Waiting for MIRA to connect". |
| P6 | Leave and tap **Start Session** again. | "You already have an open session" — the same session, not a new one. |
| P7 | **Cancel Session** → Keep Session, then Cancel Session → Cancel Session. | Keep: nothing changes. Cancel: "Session cancelled", back to Exercises. |
| P8 | Profile → **Exercise History**. | The cancelled session is listed as *Cancelled*; earlier sessions unchanged. Home's recent sessions also show it after returning. |
| P9 | **Progress**. | Totals and recent scores/feedback; empty states if there is no data. |
| P10 | **Profile**. | Avatar **AD**, Patient badge, `patient code · Lower Back Pain`, Active Exercises and Completed Sessions correct, Care section lists Dr. Sara Demo. Edit name in My Information → Profile and Home show it on return. |
| P11 | **Change Password** (optional). | Mismatch / under 10 characters / same as current password show clear errors. A valid change shows "Password updated"; sign out and sign in with the new password. If "please sign out and sign in again" appears, the project requires a recent sign-in: do that and retry. |
| P12 | **Sign Out** with confirmation. | Returns to Login. |

## Also check

- Pull to refresh on every list.
- Airplane mode on a list screen → "You appear to be offline" with **Try again**.
- Long names and a small phone: header and cards wrap, nothing overlaps the tab bar.
