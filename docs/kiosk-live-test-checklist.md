# MIRA — Kiosk Live Test Checklist (Phase 3A)

End-to-end test of pairing and the development exercise runner. Synthetic demo
accounts only; passwords come from `scripts/seed.env` and are never written here.
No scores or AI feedback exist in this phase.

| Account | Email | Used on |
| --- | --- | --- |
| Ahmed Demo | `mira.patient.demo@example.com` | Patient phone (Expo Go) |
| Dr. Sara Demo | `mira.therapist.demo@example.com` | Therapist phone |
| MIRA (demo robot) | `mira.kiosk.demo@example.com` (device `MIRA-DEMO-01`) | Kiosk browser |

## Prerequisites — exact commands (run from `C:\Projects\MIRA`)

Steps marked **(hosted)** change the development Supabase project and need
explicit approval first. Run them in this order.

```bash
# 0. Check what the hosted project already has (read-only).
npx supabase migration list            # see the ordering note below step 0
npx supabase functions list            # expect pair-session, create-session-pairing, remove-patient?, kiosk-session?
npx supabase secrets list              # MIRA_PAIRING_CODE_SECRET must be listed (value is never shown)

#    Pending migrations must be applied in this order (db push does so):
#      20261002101500_remove_patient_relationship
#      20261005120000_kiosk_session_execution      (byte-identical to the 5 Oct version)
#      20261012120000_kiosk_require_completed_set  (correction; guarded)
#    Any OTHER local-only or remote-only version in the list: stop and investigate.

# 1. (hosted) Preview, then apply pending migrations.
npx supabase db push --dry-run
npx supabase db push
#    If 20261012120000 fails with "differs from the reviewed versions", the hosted
#    function was changed outside the migrations: do NOT repair the history;
#    inspect the hosted function first.

# 2. (hosted) Deploy the Edge Functions changed locally.
npx supabase functions deploy kiosk-session      # now also rejects zero-set completion (validate.ts)
npx supabase functions deploy remove-patient      # only if step 0 shows it missing

# 3. (hosted) Create the synthetic demo kiosk account and device MIRA-DEMO-01.
#    First add MIRA_DEMO_KIOSK_PASSWORD=<10+ chars> to scripts/seed.env (git-ignored).
npm run seed:demo
npm run verify:demo                    # kiosk line should report OK, not SKIP

# 4. Kiosk configuration (local file, git-ignored). Publishable values only —
#    the same URL and publishable key as mobile/.env (EXPO_PUBLIC_* -> VITE_*).
cp kiosk/.env.example kiosk/.env       # then fill VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY

# 5. Run the apps.
cd kiosk && npm run dev                # open the printed URL in a landscape browser window
cd mobile && npx expo start -c         # second terminal; open in Expo Go
```

Before starting: Ahmed has at least two active prescriptions (assign them as
Dr. Sara Demo if needed) and **no open session** (cancel a pending one from the
phone; an *active* one can now be ended from the kiosk with **End Session**).

## End-to-end flow

| # | Step | Expected |
| --- | --- | --- |
| 1 | Start the MIRA mobile app. | Opening screen, then Login. |
| 2 | Sign in as Ahmed Demo. | Patient Home. |
| 3 | Exercises → **Start Session**. | "Your session is ready", status *Not started*. |
| 4 | **Connect to MIRA**. | A 6-digit code with a 5:00 countdown. Keep this screen open. |
| 5 | Open the kiosk app. | MIRA logo, "Ready for your rehabilitation session", keypad. |
| 6 | Sign in as the demo robot (`mira.kiosk.demo@example.com`) if asked. | Pairing screen. |
| 7 | Enter the code → **Connect**. | Phone switches to "Connected to MIRA". |
| 8 | Kiosk overview. | "Welcome, Ahmed Demo" and each exercise (code, name, image, sets × repetitions). |
| 9 | **Begin Session**. | Exercise 1 preparation: image, description, instructions, therapist instructions if any. |
| 10 | **Begin Exercise**. | 3 – 2 – 1 – BEGIN, then the exercise screen with "Set 1 of N", "0 of R repetitions" and the note that automatic tracking comes next phase. |
| 11 | DEVELOPMENT CONTROLS: **+ Repetition** until R, **Complete Set**, repeat for every set. | Counters advance; you cannot exceed the prescription. |
| 12 | **Complete Exercise**. | Next exercise's preparation screen. |
| 13 | Continue the remaining exercises (optionally **Skip Exercise** → confirm on one). | Each completes or is skipped in order. |
| 14 | Complete the final exercise. | Session is completed automatically. |
| 15 | Kiosk shows **Session Complete**. | ✓, "Great work…", "X of Y exercises completed" (· skipped if any). No score. |
| 16 | **Finish**. | Kiosk returns to the pairing screen (still signed in). |
| 17 | Phone: Profile → Exercise History. | Session shows *Completed*; detail shows each exercise Completed/Skipped and "Completed: S of S sets · N repetitions in total". |
| 18 | Therapist app (Dr. Sara Demo) → Ahmed → Recent Sessions (or Sessions tab). | Same session *Completed*; detail opens. |
| 19 | Check results. | No scores, no AI feedback anywhere for this session. |

## Additional checks

- **Recovery:** during step 11, refresh the kiosk browser. It returns to the
  overview of the same session ("Continue Session"); completed exercises stay
  completed; the current exercise shows **Resume Exercise** and its repetition
  counters restart from 0 (live counters are not persisted).
- **End Session:** start another session, pair it, then tap **End Session** →
  confirm. Kiosk returns to pairing; the phone's history shows *Cancelled*;
  Ahmed can start a new session again.
- **Wrong / expired / reused code**, and 6 wrong codes in a row (rate limit):
  generic messages only, no technical errors.
- **Offline:** disconnect the kiosk network during an exercise and tap Complete
  Exercise: a "MIRA is offline" message; reconnect and tap again — no duplicate
  effects.
- Admin exit: press and hold the faint ⚙ (top right) for ~1.5 s.
