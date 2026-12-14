// Scenario 1: Individual rehabilitation (DEVELOPMENT SIMULATION).
// Real dashboard, real Edge Functions, real local database; the patient and
// camera are simulated (pose service on 8767), scores are SYNTHETIC.

import { createPatient, ensureStaff, exerciseIds, KIOSK, SIM_PASSWORD, THERAPIST } from '../lib/accounts.mjs';
import { checkFinishedSession, checkPatientView, checkTherapistView } from '../lib/checks.mjs';
import { driveSession, enterAndCalibrate } from '../lib/individual.mjs';
import { pose } from '../lib/runner.mjs';
import { fn, rest, signIn } from '../lib/supa.mjs';

export const title = 'Individual rehabilitation';

export async function prescribe(run, therapistToken, patient, exercises, { codes = ['E1', 'E2', 'E3', 'E4', 'E5'], sets = 2, reps = 5, rest_seconds = 15 } = {}) {
  for (const code of codes) {
    const r = await fn(therapistToken, 'manage-prescription', {
      action: 'create', patient_id: patient.patientId, exercise_id: exercises[code].id, sets, repetitions: reps, rest_seconds,
    });
    if (!r.ok) throw new Error(`manage-prescription ${code}: ${r.status} ${r.data?.code ?? ''}`);
  }
  run.log(`Therapist assigns ${codes.join(', ')} (${sets} sets × ${reps} reps, ${rest_seconds} s rest)`);
}

// Patient app: scan the robot's link QR and start today's session on MIRA.
export async function linkAndStart(run, patient) {
  await run.until(() => run.qr.link, { what: 'robot link QR', timeout: 30000 });
  const preview = await fn(patient.token, 'robot-link', { action: 'preview', qr: run.qr.link });
  run.check(`${patient.label} app: QR preview shows the robot`, preview.ok, preview.data?.device_name ?? preview.data?.code);
  const claim = await fn(patient.token, 'robot-link', { action: 'claim', qr: run.qr.link, confirm_move: true });
  run.check(`${patient.label} app: linked to MIRA`, claim.ok && claim.data?.linked, claim.data?.code ?? '');
  await run.wait(2500);
  const start = await fn(patient.token, 'start-session', { mode: 'linked' });
  run.check(`${patient.label} app: "Start on MIRA" accepted`, start.ok, start.data?.code ?? `${start.data?.exercise_count} exercises`);
  return start.data;
}

export async function run(run) {
  const runId = run.id.slice(11, 19).replace(/-/g, '');
  let therapist, patient, exercises;

  await run.step('Therapist signs in', async () => {
    await ensureStaff();
    therapist = await signIn(THERAPIST.email, SIM_PASSWORD);
    run.check('Therapist signed in', Boolean(therapist.token));
  });
  await run.step('Therapist registers a synthetic patient', async () => {
    patient = await createPatient(therapist.token, { label: 'Amal', runId }, (m) => run.log(m));
    run.check('Patient registered and onboarded', Boolean(patient.patientId), patient.code);
  });
  await run.step('Therapist records consent for face recognition', async () => {
    const r = await fn(therapist.token, 'face-enrollment', { action: 'consent', patient_id: patient.patientId });
    run.check('Consent recorded', r.ok, r.data?.code ?? '');
    run.log('Note: individual sessions identify the patient by the QR link; face enrolment is done in the group identification screen (see the group scenarios).');
  });
  await run.step('Therapist assigns all five exercises', async () => {
    exercises = await exerciseIds();
    await prescribe(run, therapist.token, patient, exercises);
  });
  await run.step('Patient signs in and views the prescription', async () => {
    const a = await rest(patient.token, 'assignments?is_active=eq.true&select=id,sets,repetitions,rest_seconds');
    run.check('Patient sees 5 active assignments', a.ok && a.data.length === 5, `${a.data?.length}`);
  });
  await run.step('Dashboard: MIRA signs in', async () => {
    await run.resetWorld();
    await run.open();
    await run.signInKiosk(KIOSK.email, SIM_PASSWORD);
    await run.shot('home');
  });
  await run.step('Dashboard: Individual session shows the link QR', async () => {
    await run.click(/^Individual session/);
    await run.waitText(/Link MIRA to your phone|Scan/i);
    await run.wait(1500);
    await run.shot('link-qr');
  });
  await run.step('Patient scans the QR and taps "Start on MIRA"', async () => {
    await linkAndStart(run, patient);
  });
  await run.step('Patient steps in; joints become visible', async () => {
    await enterAndCalibrate(run, 'P1', 0);
    await run.shot('patient-visible');
  });
  await run.step('Session: demonstration, reps, verification, rest, all exercises', async () => {
    const result = await driveSession(run, { exercises, id: 'P1' });
    run.check('Session reached the completion screen', result.completed);
  });
  await run.step('Results saved and visible per permissions', async () => {
    await checkFinishedSession(run, 'Amal', patient, { exerciseCount: 5 });
    await checkPatientView(run, 'Amal', patient);
    await checkTherapistView(run, therapist.token, [patient]);
  });
  await pose({ cmd: 'leave', id: 'P1' }).catch(() => {});
}
