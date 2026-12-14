// DEVELOPMENT SIMULATION accounts (local stack only). All synthetic.
//  * Staff (created once, service role, like scripts/seed-mira2-local.mts):
//      SIMULATION Therapist  mira2.sim.therapist@example.com
//      MIRA SIMULATION robot mira2.sim.kiosk@example.com  (device MIRA2-SIM-01)
//  * Patients: created per run THROUGH THE APP'S OWN FLOW (therapist
//    create-patient -> email verification in Mailpit -> temporary password ->
//    complete-password-change -> complete_my_profile). Names start with "SIM".
// Simulated records stay isolated under these accounts; nothing touches the
// demo (mira2.*) or any real account.

import { adminCreateUser, adminFindUser, adminRest, fn, rpc, signIn, verifyEmail } from './supa.mjs';

export const SIM_PASSWORD = 'Mira2-Sim-Local!'; // local stack only, documented in simulation/README.md
export const THERAPIST = { email: 'mira2.sim.therapist@example.com', name: 'SIMULATION Therapist' };
export const KIOSK = { email: 'mira2.sim.kiosk@example.com', name: 'MIRA SIMULATION', deviceCode: 'MIRA2-SIM-01' };

async function one(query) {
  const r = await adminRest(query);
  if (!r.ok) throw new Error(`${query}: ${r.status}`);
  return r.data[0] ?? null;
}

export async function ensureStaff() {
  // Therapist
  let t = await adminFindUser(THERAPIST.email);
  const tid = t?.id ?? (await adminCreateUser(THERAPIST.email, SIM_PASSWORD));
  if (!(await one(`profiles?id=eq.${tid}&select=id`))) {
    await adminRest('profiles', 'POST', { id: tid, full_name: THERAPIST.name, role: 'therapist' });
  }
  if (!(await one(`therapists?profile_id=eq.${tid}&select=id`))) {
    await adminRest('therapists', 'POST', { profile_id: tid });
  }
  // Robot (kiosk) + device
  const k = await adminFindUser(KIOSK.email);
  const kid = k?.id ?? (await adminCreateUser(KIOSK.email, SIM_PASSWORD));
  if (!(await one(`profiles?id=eq.${kid}&select=id`))) {
    await adminRest('profiles', 'POST', { id: kid, full_name: KIOSK.name, role: 'kiosk' });
  }
  if (!(await one(`devices?profile_id=eq.${kid}&select=id`))) {
    await adminRest('devices', 'POST', { profile_id: kid, device_code: KIOSK.deviceCode, name: KIOSK.name });
  }
  return { therapistUserId: tid, kioskUserId: kid };
}

// A new synthetic patient, registered and onboarded through the real functions.
// log(step) narrates each step for the launcher.
export async function createPatient(therapistToken, { label, runId, condition = 'stroke' }, log = () => {}) {
  const email = `mira2.sim.${runId}.${label.toLowerCase()}@example.com`;
  const fullName = `SIM ${label} (synthetic)`;
  log(`Therapist registers ${fullName}`);
  const created = await fn(therapistToken, 'create-patient', { full_name: fullName, email, condition_type: condition });
  if (!created.ok) throw new Error(`create-patient: ${created.status} ${created.data?.code ?? ''}`);
  const { patient_id: patientId, patient_code: code, temporary_password: temp } = created.data;
  log(`${fullName}: email verification (local Mailpit)`);
  await verifyEmail(email);
  const first = await signIn(email, temp);
  log(`${fullName}: first sign-in, sets a new password`);
  const changed = await fn(first.token, 'complete-password-change', { new_password: SIM_PASSWORD });
  if (!changed.ok) throw new Error(`complete-password-change: ${changed.status} ${changed.data?.code ?? ''}`);
  const session = await signIn(email, SIM_PASSWORD);
  const profile = await rpc(session.token, 'complete_my_profile', { p_full_name: fullName });
  if (!profile.ok) throw new Error(`complete_my_profile: ${profile.status}`);
  return { label, email, password: SIM_PASSWORD, name: fullName, patientId, code, token: session.token, userId: session.userId };
}

export async function exerciseIds() {
  const r = await adminRest('exercises?is_active=eq.true&select=id,code,name&order=code');
  return Object.fromEntries(r.data.map((e) => [e.code, e]));
}
