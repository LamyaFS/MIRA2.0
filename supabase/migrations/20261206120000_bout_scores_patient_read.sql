-- MIRA — patients can read the AI movement-quality estimates of their OWN
-- sessions (the session report in the patient app; docs/scoring.md).
--
-- * Read only, own rows only: a bout_scores row is visible to a patient when its
--   session exercise belongs to one of their own sessions, and only once they
--   are fully onboarded (same rule as public.scores / public.feedback).
-- * Unchanged: linked therapists still read all bouts of their patients; the
--   robot still has no direct access (it writes through kiosk-session only);
--   rows stay immutable; therapist_notes stay therapist-only.
-- * No new grants: authenticated already has column-level SELECT on the table
--   (20261120120000, 20261205120000). The patient app shows the total score,
--   the low-confidence flag and the not-scored reason, never PO/CF or the hash.
-- =============================================================================

create policy bout_scores_select_own_onboarded
  on public.bout_scores
  for select
  to authenticated
  using (
    (select private.is_patient_fully_onboarded())
    and exists (
      select 1
      from public.session_exercises se
      join public.rehab_sessions rs on rs.id = se.rehab_session_id
      where se.id = bout_scores.session_exercise_id
        and rs.patient_id = (select private.current_patient_id())
    )
  );

comment on table public.bout_scores is
  'Exercise check + AI movement-quality estimate per bout of 5 repetitions: KIMORE models (PO/CF/TS) or '
  'MIRA15 (TS only), optionally low confidence; or a not-scored reason (with the detected exercise for '
  'different_exercise). Written only by the robot for its own session; read by linked therapists and by '
  'the patient for their own sessions. Immutable.';
