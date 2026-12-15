// Scenario 4: Simulated navigation (DEVELOPMENT SIMULATION). MIRA does NOT move:
// the patient "calls MIRA" from the app (real navigation-request function), the
// robot dashboard shows the call, staff mark the simulated arrival (PIN), then
// the normal QR link, identification by link and rehabilitation follow.

import { createPatient, exerciseIds, KIOSK, SIM_PASSWORD, THERAPIST } from '../lib/accounts.mjs';
import { checkFinishedSession, checkPatientView } from '../lib/checks.mjs';
import { driveSession, enterAndCalibrate } from '../lib/individual.mjs';
import { adminRest, fn, signIn } from '../lib/supa.mjs';
import { linkAndStart, prescribe } from './individual.mjs';

export const title = 'Simulated navigation (MIRA does not move)';

export async function run(run) {
  const runId = run.id.slice(11, 19).replace(/-/g, '');
  let therapist, patient, exercises, call;

  await run.step('Therapist registers a synthetic patient and prescribes', async () => {
    therapist = await signIn(THERAPIST.email, SIM_PASSWORD);
    patient = await createPatient(therapist.token, { label: 'Eman', runId }, (m) => run.log(m));
    exercises = await exerciseIds();
    await prescribe(run, therapist.token, patient, exercises, { codes: ['E2', 'E3'], sets: 1, reps: 5, rest_seconds: 10 });
  });
  await run.step('Earlier visit: the patient linked the app to this MIRA', async () => {
    await run.resetWorld();
    await run.open();
    await run.signInKiosk(KIOSK.email, SIM_PASSWORD);
    await run.click(/^Individual session/);
    await run.until(() => run.qr.link, { what: 'robot link QR', timeout: 30000 });
    const claim = await fn(patient.token, 'robot-link', { action: 'claim', qr: run.qr.link, confirm_move: true });
    run.check('Patient app linked to MIRA', claim.ok && claim.data?.linked, claim.data?.code ?? '');
    await run.wait(2500);
    await run.shot('linked');
    await run.tryClick(/^Modes|^Back$/);
    await run.waitText(/Choose how MIRA works today/, 30000);
  });
  await run.step('Dashboard: MIRA waits for calls', async () => {
    await run.click(/^Wait for calls/);
    await run.wait(2000);
    await run.shot('waiting-for-calls');
  });
  await run.step('Patient taps "Call MIRA" in the app', async () => {
    const r = await fn(patient.token, 'navigation-request', { action: 'call', location_label: 'Room 12 (simulation)' });
    call = r.data?.request;
    run.check('Call recorded', r.ok && call?.status === 'requested', r.data?.code ?? '');
    await run.waitText(/Room 12 \(simulation\)/, 20000);
    run.check('Robot dashboard shows the call', true);
    run.check('Dashboard says this is a simulation', /simulation/i.test(await run.text()));
    await run.shot('call-received');
  });
  await run.step('Staff send MIRA (PIN); simulated trip; arrival', async () => {
    run.log('Simulated travel: MIRA does not move; the dashboard shows a simulated trip.');
    await run.click(/Staff: Send MIRA/);
    await run.until(() => run.passPin(), { what: 'PIN dialog', timeout: 10000 });
    run.check('Trip labelled as simulated', /simulat/i.test(await run.text()));
    await run.shot('simulated-trip');
    await run.until(async () => {
      const r = (await adminRest(`navigation_requests?id=eq.${call.id}&select=status`)).data[0];
      return r?.status === 'simulated_arrived';
    }, { what: 'simulated arrival', timeout: 40000 });
    const row = (await adminRest(`navigation_requests?id=eq.${call.id}&select=status,simulated`)).data[0];
    run.check('Arrival saved as SIMULATED', row?.status === 'simulated_arrived' && row?.simulated === true, JSON.stringify(row));
    await run.shot('arrived-link-qr');
  });
  await run.step('Patient taps "Start on MIRA"; rehabilitation', async () => {
    if (/Link MIRA to your phone|Scan to link/i.test(await run.text())) {
      await linkAndStart(run, patient);
    } else {
      const start = await fn(patient.token, 'start-session', { mode: 'linked' });
      run.check('Eman app: "Start on MIRA" accepted', start.ok, start.data?.code ?? `${start.data?.exercise_count} exercises`);
    }
    await enterAndCalibrate(run, 'N1', 0);
    const result = await driveSession(run, { exercises, id: 'N1' });
    run.check('Session reached the completion screen', result.completed);
    const row = (await adminRest(`navigation_requests?id=eq.${call.id}&select=status`)).data[0];
    run.check('Navigation request completed when the session started', row?.status === 'completed', row?.status);
  });
  await run.step('Results saved', async () => {
    await checkFinishedSession(run, 'Eman', patient, { exerciseCount: 2 });
    await checkPatientView(run, 'Eman', patient);
  });
}
