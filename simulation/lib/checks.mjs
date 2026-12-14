// Database checks after a simulated session (service role, local stack only),
// and what each app may see under its own permissions (the user's token, RLS).

import { SYNTHETIC_SCORE_SHA256 } from './synthetic.mjs';
import { adminRest, rest } from './supa.mjs';

export async function sessionRecords(patientId) {
  const sessions = (await adminRest(`rehab_sessions?patient_id=eq.${patientId}&select=id,status,group_session_id,device_id&order=created_at.desc`)).data;
  const session = sessions[0];
  if (!session) return { session: null, exercises: [], attempts: [], bouts: [] };
  const exercises = (await adminRest(`session_exercises?rehab_session_id=eq.${session.id}&select=id,sequence_number,status,sets_completed,repetitions_completed,prescribed_sets,prescribed_repetitions&order=sequence_number`)).data;
  const ids = exercises.map((e) => e.id).join(',');
  const attempts = ids ? (await adminRest(`set_attempts?session_exercise_id=in.(${ids})&select=id,session_exercise_id,set_number,attempt_number,outcome,predicted_exercise,confidence,camera_source,assessment_mode,score_unavailable_reason`)).data : [];
  const bouts = ids ? (await adminRest(`bout_scores?session_exercise_id=in.(${ids})&select=id,session_exercise_id,set_number,bout_number,scored,total_score,model_kind,model_sha256,status,set_attempt_id,not_scored_reason`)).data : [];
  return { session, exercises, attempts, bouts };
}

// Standard checks for a finished session of one patient.
export async function checkFinishedSession(run, who, patient, { expectScores = true, exerciseCount } = {}) {
  const r = await sessionRecords(patient.patientId);
  run.check(`${who}: session saved as completed`, r.session?.status === 'completed', r.session?.status);
  if (exerciseCount) run.check(`${who}: ${exerciseCount} exercise(s) in the session`, r.exercises.length === exerciseCount, String(r.exercises.length));
  run.check(`${who}: every exercise completed`, r.exercises.length > 0 && r.exercises.every((e) => e.status === 'completed'),
    r.exercises.map((e) => `${e.sequence_number}:${e.status}:${e.sets_completed}x${e.repetitions_completed}`).join(' '));
  run.check(`${who}: no set attempt left in progress`, r.attempts.every((a) => a.outcome !== 'in_progress'),
    `${r.attempts.length} attempts: ${[...new Set(r.attempts.map((a) => a.outcome))].join(', ')}`);
  if (expectScores) {
    const missing = [];
    for (const e of r.exercises) {
      for (let set = 1; set <= (e.sets_completed ?? 0); set++) {
        if (!r.attempts.some((a) => a.session_exercise_id === e.id && a.set_number === set && a.outcome === 'verified')) missing.push(`${e.sequence_number}.${set}`);
      }
    }
    run.check(`${who}: every completed set has a verified attempt`, missing.length === 0, missing.length ? `missing: ${missing.join(' ')}` : `${r.attempts.length} attempts`);
    const accepted = r.bouts.filter((b) => b.status === 'accepted' && b.scored);
    run.check(`${who}: accepted bout scores saved`, accepted.length > 0, `${accepted.length} accepted, ${r.bouts.length} bouts in all`);
    run.check(`${who}: every scored bout carries the SYNTHETIC score hash`,
      r.bouts.filter((b) => b.scored).every((b) => b.model_sha256 === SYNTHETIC_SCORE_SHA256));
    run.check(`${who}: no provisional bout left`, r.bouts.every((b) => b.status !== 'provisional'));
  }
  return r;
}

// What the patient's own app can read (RLS): own session, accepted bouts only.
export async function checkPatientView(run, who, patient, others = []) {
  const own = await rest(patient.token, `bout_scores?select=id,status,total_score`);
  run.check(`${who} app: sees accepted bouts only`, own.ok && own.data.every((b) => b.status === 'accepted'), `${own.data?.length ?? 0} rows`);
  const sessions = await rest(patient.token, 'rehab_sessions?select=id,patient_id');
  run.check(`${who} app: sees only own sessions`, sessions.ok && sessions.data.every((s) => s.patient_id === patient.patientId),
    `${sessions.data?.length ?? 0} sessions`);
  for (const other of others) {
    const theirs = await rest(patient.token, `rehab_sessions?patient_id=eq.${other.patientId}&select=id`);
    run.check(`${who} app: cannot read ${other.label}'s sessions`, theirs.ok && theirs.data.length === 0);
  }
}

export async function checkTherapistView(run, therapistToken, patients) {
  for (const p of patients) {
    const s = await rest(therapistToken, `rehab_sessions?patient_id=eq.${p.patientId}&select=id,status`);
    run.check(`Therapist app: sees ${p.label}'s session`, s.ok && s.data.length > 0, s.data?.map((x) => x.status).join(','));
  }
}
