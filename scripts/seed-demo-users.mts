// MIRA — development-only demo user seeding / verification.
//
//   npm run seed:demo                     create or repair the two synthetic demo accounts
//                                         (+ the demo kiosk if MIRA_DEMO_KIOSK_PASSWORD is set)
//   npm run verify:demo                   read-only check of the demo accounts
//   npm run seed:kiosk -- <project-ref>   KIOSK ONLY: create/verify the demo kiosk account,
//                                         kiosk profile and device; touches nothing else
//   npm run verify:kiosk -- <project-ref> read-only check of the demo kiosk only
//
// SAFETY
// * Trusted developer tool: uses the Supabase SERVER secret key from the local,
//   git-ignored scripts/seed.env. Never use this key in mobile/ or any client.
// * Seeding requires MIRA_ALLOW_DEMO_SEED=true, otherwise nothing is changed.
// * Only ever touches the two fixed synthetic @example.com accounts below.
// * Idempotent: re-running never duplicates accounts, rows or assignments,
//   and never deletes anything.
// * Uses MIRA's own rules: patients are provisioned through
//   public.provision_patient_account (backend-generated patient_code, active
//   therapist link), and all constraints/triggers stay in force.
// * Never prints passwords, tokens, keys or internal UUIDs.
// * Kiosk-only modes require the target project ref on the command line and
//   refuse to run if SUPABASE_URL points at a different project.

import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';

// ---------------------------------------------------------------------------
// Fixed synthetic demo data (development only)
// ---------------------------------------------------------------------------

// Demo passwords are NOT stored in the repository: they come from the
// git-ignored scripts/seed.env (MIRA_DEMO_THERAPIST_PASSWORD /
// MIRA_DEMO_PATIENT_PASSWORD), because the demo therapist can create patients
// on the hosted project.
const THERAPIST = {
  email: 'mira.therapist.demo@example.com',
  passwordEnv: 'MIRA_DEMO_THERAPIST_PASSWORD',
  fullName: 'Dr. Sara Demo',
} as const;

const PATIENT = {
  email: 'mira.patient.demo@example.com',
  passwordEnv: 'MIRA_DEMO_PATIENT_PASSWORD',
  fullName: 'Ahmed Demo',
  conditionType: 'lower_back_pain',
} as const;

// Optional synthetic kiosk device (Phase 3A). Seeded only when
// MIRA_DEMO_KIOSK_PASSWORD is set, so earlier seed setups keep working.
const KIOSK = {
  email: 'mira.kiosk.demo@example.com',
  passwordEnv: 'MIRA_DEMO_KIOSK_PASSWORD',
  fullName: 'MIRA',
  deviceCode: 'MIRA-DEMO-01',
  deviceName: 'MIRA',
} as const;

function kioskRequested(): boolean {
  return Boolean(process.env[KIOSK.passwordEnv]);
}

// Minimum strength for the demo passwords (never printed).
function demoPassword(envName: string): string {
  const value = process.env[envName] ?? '';
  if (value.length < 10) fail(`Set ${envName} (at least 10 characters) in scripts/seed.env.`);
  return value;
}

const DEMO_ASSIGNMENTS = [
  { code: 'E1', sets: 2, repetitions: 5, frequency: 'Daily' },
  { code: 'E3', sets: 2, repetitions: 5, frequency: 'Daily' },
  { code: 'E5', sets: 3, repetitions: 8, frequency: '3 times per week' },
] as const;

// ---------------------------------------------------------------------------
// Output helpers (no sensitive values are ever passed to these)
// ---------------------------------------------------------------------------

type Outcome = 'created' | 'already existed' | 'updated' | 'replaced';

function report(item: string, outcome: Outcome): void {
  console.log(`  ${outcome.padEnd(15)} ${item}`);
}

class SeedError extends Error {}

function fail(message: string): never {
  throw new SeedError(message);
}

function dbError(step: string, error: { code?: string; message?: string } | null): never {
  fail(`${step} failed${error?.code ? ` (${error.code})` : ''}${error?.message ? `: ${error.message}` : ''}`);
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

function createAdminClient(): SupabaseClient {
  const url = process.env.SUPABASE_URL;
  // Prefer the new secret key; accept the legacy service_role key.
  const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !key) {
    fail('Set SUPABASE_URL and SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) in scripts/seed.env.');
  }
  if (key.startsWith('sb_publishable_')) {
    fail('A publishable key cannot seed accounts. Use the server secret key (never in mobile/).');
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

// Project identity: the ref given on the command line must match SUPABASE_URL
// (https://<ref>.supabase.co). A local stack (127.0.0.1 / localhost) must be
// named explicitly as "local".
function assertProjectRef(expected: string | undefined): void {
  if (!expected) fail('Pass the target project ref, e.g. "npm run seed:kiosk -- <project-ref>".');
  let host = '';
  try {
    host = new URL(process.env.SUPABASE_URL ?? '').hostname;
  } catch {
    fail('SUPABASE_URL is not a valid URL.');
  }
  const actual =
    host === '127.0.0.1' || host === 'localhost' ? 'local' : /^([a-z0-9]{20})\.supabase\.co$/.exec(host)?.[1];
  if (!actual) fail('SUPABASE_URL is not a Supabase project URL.');
  if (actual !== expected) {
    fail(`SUPABASE_URL targets project "${actual}", not "${expected}". Aborting without changes.`);
  }
  console.log(`Target project: ${actual}`);
}

// ---------------------------------------------------------------------------
// Auth users
// ---------------------------------------------------------------------------

async function findAuthUser(admin: SupabaseClient, email: string): Promise<User | null> {
  const perPage = 1000;
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
    if (error) dbError('List Auth users', { code: error.code, message: error.message });
    const match = data.users.find((user) => user.email?.toLowerCase() === email);
    if (match) return match;
    if (data.users.length < perPage) return null;
  }
}

// Creates the demo Auth user (email confirmed for development), or reuses the
// existing one and re-applies the fixed demo password + confirmation.
async function ensureAuthUser(
  admin: SupabaseClient,
  account: { email: string; passwordEnv: string },
  label: string,
): Promise<User> {
  const password = demoPassword(account.passwordEnv);
  const existing = await findAuthUser(admin, account.email);
  if (!existing) {
    const { data, error } = await admin.auth.admin.createUser({
      email: account.email,
      password,
      email_confirm: true, // development-only: demo inboxes do not exist
    });
    if (error || !data.user) dbError(`Create ${label} Auth user`, error);
    report(`${label} Auth user`, 'created');
    return data.user;
  }

  const { error } = await admin.auth.admin.updateUserById(existing.id, {
    password,
    email_confirm: true,
  });
  if (error) dbError(`Update ${label} Auth user`, error);
  report(`${label} Auth user (demo password + email confirmation re-applied)`, 'already existed');
  return existing;
}

// ---------------------------------------------------------------------------
// Therapist
// ---------------------------------------------------------------------------

async function ensureTherapist(admin: SupabaseClient, user: User): Promise<string> {
  const { data: profile, error: profileError } = await admin
    .from('profiles')
    .select('role, must_change_password, temporary_password_expires_at, profile_completed_at')
    .eq('id', user.id)
    .maybeSingle();
  if (profileError) dbError('Read therapist profile', profileError);

  if (!profile) {
    const { error } = await admin.from('profiles').insert({
      id: user.id,
      full_name: THERAPIST.fullName,
      role: 'therapist',
      must_change_password: false,
      temporary_password_expires_at: null,
      profile_completed_at: new Date().toISOString(),
    });
    if (error) dbError('Create therapist profile', error);
    report('Therapist profile', 'created');
  } else {
    if (profile.role !== 'therapist') {
      fail(`The demo therapist email is linked to a "${profile.role}" profile. Aborting without changes.`);
    }
    if (profile.must_change_password || profile.temporary_password_expires_at || !profile.profile_completed_at) {
      const { error } = await admin
        .from('profiles')
        .update({
          must_change_password: false,
          temporary_password_expires_at: null,
          profile_completed_at: profile.profile_completed_at ?? new Date().toISOString(),
        })
        .eq('id', user.id);
      if (error) dbError('Update therapist profile', error);
      report('Therapist profile', 'updated');
    } else {
      report('Therapist profile', 'already existed');
    }
  }

  const { data: therapist, error: therapistError } = await admin
    .from('therapists')
    .select('id')
    .eq('profile_id', user.id)
    .maybeSingle();
  if (therapistError) dbError('Read therapists row', therapistError);
  if (therapist) {
    report('Therapists row', 'already existed');
    return therapist.id as string;
  }

  const { data: created, error: insertError } = await admin
    .from('therapists')
    .insert({ profile_id: user.id })
    .select('id')
    .single();
  if (insertError) dbError('Create therapists row', insertError);
  report('Therapists row', 'created');
  return created.id as string;
}

// ---------------------------------------------------------------------------
// Patient
// ---------------------------------------------------------------------------

async function ensurePatient(
  admin: SupabaseClient,
  user: User,
  therapistUser: User,
  therapistId: string,
): Promise<string> {
  const { data: profile, error: profileError } = await admin
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .maybeSingle();
  if (profileError) dbError('Read patient profile', profileError);

  if (!profile) {
    // Same backend-safe mechanism as the create-patient Edge Function:
    // profile + patients row (opaque generated code) + active therapist link.
    const { error } = await admin.rpc('provision_patient_account', {
      p_auth_user_id: user.id,
      p_therapist_profile_id: therapistUser.id,
      p_full_name: PATIENT.fullName,
      p_condition_type: PATIENT.conditionType,
    });
    if (error) dbError('Provision patient', error);
    report('Patient profile + patients row + therapist link (provision_patient_account)', 'created');
  } else if (profile.role !== 'patient') {
    fail(`The demo patient email is linked to a "${profile.role}" profile. Aborting without changes.`);
  } else {
    report('Patient profile', 'already existed');
  }

  const { data: patient, error: patientError } = await admin
    .from('patients')
    .select('id, created_by_therapist_id')
    .eq('profile_id', user.id)
    .maybeSingle();
  if (patientError) dbError('Read patients row', patientError);
  if (!patient) fail('The demo patient profile exists without a patients row. Resolve manually; nothing else was changed.');
  if (patient.created_by_therapist_id !== therapistId) {
    fail('The demo patient was created by a different therapist. Aborting without further changes.');
  }

  // Development shortcut: mark onboarding complete (password is the fixed demo
  // password; email confirmed above). Values satisfy all profile constraints.
  const { data: state, error: stateError } = await admin
    .from('profiles')
    .select('must_change_password, temporary_password_expires_at, profile_completed_at')
    .eq('id', user.id)
    .single();
  if (stateError) dbError('Read patient onboarding state', stateError);
  if (state.must_change_password || state.temporary_password_expires_at || !state.profile_completed_at) {
    const { error } = await admin
      .from('profiles')
      .update({
        must_change_password: false,
        temporary_password_expires_at: null,
        profile_completed_at: state.profile_completed_at ?? new Date().toISOString(),
      })
      .eq('id', user.id);
    if (error) dbError('Complete patient onboarding', error);
    report('Patient onboarding state (fully onboarded)', 'updated');
  } else {
    report('Patient onboarding state (fully onboarded)', 'already existed');
  }

  // Active relationship (normally created by provisioning).
  const { data: link, error: linkError } = await admin
    .from('therapist_patients')
    .select('id')
    .eq('therapist_id', therapistId)
    .eq('patient_id', patient.id)
    .eq('is_active', true)
    .maybeSingle();
  if (linkError) dbError('Read therapist-patient link', linkError);
  if (link) {
    report('Active therapist-patient link', 'already existed');
  } else {
    const { error } = await admin
      .from('therapist_patients')
      .insert({ therapist_id: therapistId, patient_id: patient.id });
    if (error) dbError('Create therapist-patient link', error);
    report('Active therapist-patient link', 'created');
  }

  return patient.id as string;
}

// ---------------------------------------------------------------------------
// Assignments
// ---------------------------------------------------------------------------

async function ensureAssignments(admin: SupabaseClient, patientId: string, therapistId: string): Promise<void> {
  for (const wanted of DEMO_ASSIGNMENTS) {
    const { data: exercise, error: exerciseError } = await admin
      .from('exercises')
      .select('id, name')
      .eq('code', wanted.code)
      .eq('is_active', true)
      .maybeSingle();
    if (exerciseError) dbError(`Read exercise ${wanted.code}`, exerciseError);
    if (!exercise) fail(`Active exercise ${wanted.code} not found. Were the exercise migrations applied?`);

    const label = `Assignment ${wanted.code} ${exercise.name}`;
    const { data: existing, error: existingError } = await admin
      .from('assignments')
      .select('id, sets, repetitions, frequency, instructions')
      .eq('patient_id', patientId)
      .eq('therapist_id', therapistId)
      .eq('exercise_id', exercise.id)
      .eq('is_active', true)
      .maybeSingle();
    if (existingError) dbError(`Read ${label}`, existingError);

    if (
      existing &&
      existing.sets === wanted.sets &&
      existing.repetitions === wanted.repetitions &&
      existing.frequency === wanted.frequency &&
      existing.instructions === null
    ) {
      report(label, 'already existed');
      continue;
    }

    // Prescriptions are immutable: deactivate the differing one, then insert.
    if (existing) {
      const { error } = await admin.from('assignments').update({ is_active: false }).eq('id', existing.id);
      if (error) dbError(`Deactivate outdated ${label}`, error);
    }
    const { error } = await admin.from('assignments').insert({
      patient_id: patientId,
      therapist_id: therapistId,
      exercise_id: exercise.id,
      sets: wanted.sets,
      repetitions: wanted.repetitions,
      frequency: wanted.frequency,
    });
    if (error) dbError(`Create ${label}`, error);
    report(label, existing ? 'replaced' : 'created');
  }
}

// ---------------------------------------------------------------------------
// Verify (read-only)
// ---------------------------------------------------------------------------

async function verify(admin: SupabaseClient): Promise<boolean> {
  let ok = true;
  const check = (label: string, passed: boolean) => {
    console.log(`  ${passed ? 'PASS' : 'FAIL'}  ${label}`);
    if (!passed) ok = false;
  };

  console.log('Therapist');
  const therapistUser = await findAuthUser(admin, THERAPIST.email);
  check('Auth user exists', Boolean(therapistUser));
  check('Email confirmed', Boolean(therapistUser?.email_confirmed_at));
  let therapistId: string | null = null;
  if (therapistUser) {
    const { data: profile } = await admin.from('profiles').select('role').eq('id', therapistUser.id).maybeSingle();
    check('Profile role = therapist', profile?.role === 'therapist');
    const { data: therapist } = await admin.from('therapists').select('id').eq('profile_id', therapistUser.id).maybeSingle();
    check('Therapists row exists', Boolean(therapist));
    therapistId = (therapist?.id as string | undefined) ?? null;
  }

  console.log('Patient');
  const patientUser = await findAuthUser(admin, PATIENT.email);
  check('Auth user exists', Boolean(patientUser));
  check('Email confirmed', Boolean(patientUser?.email_confirmed_at));
  if (patientUser) {
    const { data: profile } = await admin
      .from('profiles')
      .select('role, must_change_password, temporary_password_expires_at, profile_completed_at')
      .eq('id', patientUser.id)
      .maybeSingle();
    check('Profile role = patient', profile?.role === 'patient');
    check(
      'Fully onboarded (email confirmed, password replaced, profile completed)',
      Boolean(patientUser.email_confirmed_at) &&
        profile?.must_change_password === false &&
        profile?.temporary_password_expires_at === null &&
        Boolean(profile?.profile_completed_at),
    );

    const { data: patient } = await admin
      .from('patients')
      .select('id, patient_code, condition_type, created_by_therapist_id')
      .eq('profile_id', patientUser.id)
      .maybeSingle();
    check('Patients row exists', Boolean(patient));
    if (patient) {
      console.log(`        patient_code ${patient.patient_code}, condition ${patient.condition_type}`);
      check('Created by the demo therapist', patient.created_by_therapist_id === therapistId);

      const { data: link } = await admin
        .from('therapist_patients')
        .select('id')
        .eq('patient_id', patient.id)
        .eq('therapist_id', therapistId ?? '')
        .eq('is_active', true)
        .maybeSingle();
      check('Active link to the demo therapist', Boolean(link));

      const { data: assignments } = await admin
        .from('assignments')
        .select('sets, repetitions, frequency, exercise:exercises(code)')
        .eq('patient_id', patient.id)
        .eq('is_active', true);
      for (const wanted of DEMO_ASSIGNMENTS) {
        const found = (assignments ?? []).some((row) => {
          const embedded = Array.isArray(row.exercise) ? row.exercise[0] : row.exercise;
          return (
            (embedded as { code?: string } | null)?.code === wanted.code &&
            row.sets === wanted.sets &&
            row.repetitions === wanted.repetitions &&
            row.frequency === wanted.frequency
          );
        });
        check(`Active assignment ${wanted.code} (${wanted.sets} x ${wanted.repetitions}, ${wanted.frequency})`, found);
      }
    }
  }

  await verifyKiosk(admin, check);

  return ok;
}

// ---------------------------------------------------------------------------
// Kiosk (optional)
// ---------------------------------------------------------------------------

// Kiosk profile (role = kiosk) + its device row. Authorization never comes
// from user_metadata; the device is linked to the kiosk's own profile.
async function ensureKiosk(admin: SupabaseClient, user: User): Promise<void> {
  const { data: profile, error: profileError } = await admin
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .maybeSingle();
  if (profileError) dbError('Read kiosk profile', profileError);

  if (!profile) {
    const { error } = await admin.from('profiles').insert({
      id: user.id,
      full_name: KIOSK.fullName,
      role: 'kiosk',
      must_change_password: false,
      temporary_password_expires_at: null,
      profile_completed_at: new Date().toISOString(),
    });
    if (error) dbError('Create kiosk profile', error);
    report('Kiosk profile', 'created');
  } else if (profile.role !== 'kiosk') {
    fail(`The demo kiosk email is linked to a "${profile.role}" profile. Aborting without changes.`);
  } else {
    report('Kiosk profile', 'already existed');
  }

  const { data: device, error: deviceError } = await admin
    .from('devices')
    .select('is_active')
    .eq('profile_id', user.id)
    .maybeSingle();
  if (deviceError) dbError('Read kiosk device', deviceError);

  if (!device) {
    const { error } = await admin.from('devices').insert({
      profile_id: user.id,
      device_code: KIOSK.deviceCode,
      name: KIOSK.deviceName,
      is_active: true,
    });
    if (error) dbError('Create kiosk device', error);
    report(`Kiosk device ${KIOSK.deviceCode}`, 'created');
  } else if (!device.is_active) {
    const { error } = await admin.from('devices').update({ is_active: true }).eq('profile_id', user.id);
    if (error) dbError('Re-enable kiosk device', error);
    report(`Kiosk device ${KIOSK.deviceCode} (re-enabled)`, 'updated');
  } else {
    report(`Kiosk device ${KIOSK.deviceCode}`, 'already existed');
  }
}

async function verifyKiosk(admin: SupabaseClient, check: (label: string, passed: boolean) => void): Promise<void> {
  console.log('Kiosk');
  const kioskUser = await findAuthUser(admin, KIOSK.email);
  if (!kioskUser) {
    console.log('  SKIP  demo kiosk not seeded (set MIRA_DEMO_KIOSK_PASSWORD and run seed:demo)');
    return;
  }
  check('Auth user exists', true);
  check('Email confirmed', Boolean(kioskUser.email_confirmed_at));
  const { data: profile } = await admin.from('profiles').select('role').eq('id', kioskUser.id).maybeSingle();
  check('Profile role = kiosk', profile?.role === 'kiosk');
  const { data: device } = await admin
    .from('devices')
    .select('device_code, is_active')
    .eq('profile_id', kioskUser.id)
    .maybeSingle();
  check(`Device row exists and is active (${KIOSK.deviceCode})`, Boolean(device?.is_active));
  check(`Device code is ${KIOSK.deviceCode}`, device?.device_code === KIOSK.deviceCode);
}

// ---------------------------------------------------------------------------
// Kiosk only (seed:kiosk / verify:kiosk)
// ---------------------------------------------------------------------------

// Strictly additive: creates what is missing, never resets an existing kiosk
// password, never re-enables a disabled device, and refuses any conflict
// (wrong role, a different device on the kiosk profile, or MIRA-DEMO-01
// belonging to another profile). Reads/writes ONLY the kiosk's own rows.
async function provisionKioskOnly(admin: SupabaseClient): Promise<void> {
  console.log('Kiosk (kiosk-only mode: therapist and patient accounts are not touched)');

  // All conflicts are checked BEFORE anything is created or changed.
  const existingUser = await findAuthUser(admin, KIOSK.email);
  const { data: codeOwner, error: codeError } = await admin
    .from('devices')
    .select('profile_id')
    .eq('device_code', KIOSK.deviceCode)
    .maybeSingle();
  if (codeError) dbError('Read device code', codeError);
  if (codeOwner && codeOwner.profile_id !== existingUser?.id) {
    fail(`Device code ${KIOSK.deviceCode} already belongs to another account. Aborting without changes.`);
  }

  let user: User;
  if (existingUser) {
    user = existingUser;
    const { data: profile, error } = await admin.from('profiles').select('role').eq('id', user.id).maybeSingle();
    if (error) dbError('Read kiosk profile', error);
    if (profile && profile.role !== 'kiosk') {
      fail(`The demo kiosk email is linked to a "${profile.role}" profile. Aborting without changes.`);
    }
    const { data: device, error: deviceError } = await admin
      .from('devices')
      .select('device_code, is_active')
      .eq('profile_id', user.id)
      .maybeSingle();
    if (deviceError) dbError('Read kiosk device', deviceError);
    if (device && device.device_code !== KIOSK.deviceCode) {
      fail(`The demo kiosk is linked to a different device (${device.device_code}). Aborting without changes.`);
    }
    if (device && !device.is_active) {
      fail(`Device ${KIOSK.deviceCode} is disabled. Re-enable it deliberately; nothing was changed.`);
    }
    if (!user.email_confirmed_at) {
      const { error: confirmError } = await admin.auth.admin.updateUserById(user.id, { email_confirm: true });
      if (confirmError) dbError('Confirm kiosk email', confirmError);
      report('Kiosk Auth user (email confirmed; password unchanged)', 'updated');
    } else {
      report('Kiosk Auth user (password unchanged)', 'already existed');
    }
  } else {
    const { data, error } = await admin.auth.admin.createUser({
      email: KIOSK.email,
      password: demoPassword(KIOSK.passwordEnv),
      email_confirm: true, // development-only: the demo inbox does not exist
    });
    if (error || !data.user) dbError('Create kiosk Auth user', error);
    user = data.user;
    report('Kiosk Auth user', 'created');
  }

  // Profile + device (conflicts were refused above; ensureKiosk re-checks role).
  await ensureKiosk(admin, user);
}

async function verifyKioskOnly(admin: SupabaseClient): Promise<boolean> {
  let ok = true;
  const check = (label: string, passed: boolean) => {
    console.log(`  ${passed ? 'PASS' : 'FAIL'}  ${label}`);
    if (!passed) ok = false;
  };
  const user = await findAuthUser(admin, KIOSK.email);
  if (!user) {
    console.log('Kiosk');
    check('Auth user exists', false);
    return false;
  }
  await verifyKiosk(admin, check);
  const { data: owners } = await admin.from('devices').select('profile_id').eq('device_code', KIOSK.deviceCode);
  check(
    `${KIOSK.deviceCode} belongs to the demo kiosk only`,
    (owners ?? []).length === 1 && owners?.[0]?.profile_id === user.id,
  );
  return ok;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function seed(admin: SupabaseClient): Promise<void> {
  console.log('Therapist');
  const therapistUser = await ensureAuthUser(admin, THERAPIST, 'Therapist');
  const therapistId = await ensureTherapist(admin, therapistUser);

  console.log('Patient');
  const patientUser = await ensureAuthUser(admin, PATIENT, 'Patient');
  const patientId = await ensurePatient(admin, patientUser, therapistUser, therapistId);

  console.log('Assignments');
  await ensureAssignments(admin, patientId, therapistId);

  if (kioskRequested()) {
    console.log('Kiosk');
    const kioskUser = await ensureAuthUser(admin, KIOSK, 'Kiosk');
    await ensureKiosk(admin, kioskUser);
  } else {
    console.log('Kiosk');
    console.log(`  skipped         (set ${KIOSK.passwordEnv} in scripts/seed.env to seed the demo kiosk)`);
  }
}

async function main(): Promise<void> {
  const mode = process.argv[2];
  if (mode !== 'seed' && mode !== 'verify' && mode !== 'seed-kiosk' && mode !== 'verify-kiosk') {
    fail('Usage: seed-demo-users.mts <seed | verify | seed-kiosk <project-ref> | verify-kiosk <project-ref>>');
  }
  if (mode === 'seed-kiosk' || mode === 'verify-kiosk') assertProjectRef(process.argv[3]);

  if ((mode === 'seed' || mode === 'seed-kiosk') && process.env.MIRA_ALLOW_DEMO_SEED !== 'true') {
    console.error(
      'Refusing to seed: set MIRA_ALLOW_DEMO_SEED=true (development projects only). No changes were made.',
    );
    process.exitCode = 1;
    return;
  }

  const admin = createAdminClient();

  if (mode === 'seed-kiosk') {
    // Only the kiosk password is required (used only when the account is new).
    demoPassword(KIOSK.passwordEnv);
    console.log('MIRA demo kiosk seed (synthetic kiosk account and device only)\n');
    await provisionKioskOnly(admin);
    console.log('\nDone. Run "npm run verify:kiosk -- <project-ref>" to check the result.');
    return;
  }

  if (mode === 'verify-kiosk') {
    console.log('MIRA demo kiosk verification (read-only)\n');
    const ok = await verifyKioskOnly(admin);
    console.log(ok ? '\nAll checks passed.' : '\nSome checks failed.');
    if (!ok) process.exitCode = 1;
    return;
  }

  if (mode === 'seed') {
    demoPassword(THERAPIST.passwordEnv);
    demoPassword(PATIENT.passwordEnv);
    if (kioskRequested()) demoPassword(KIOSK.passwordEnv);
    console.log('MIRA demo seed (synthetic development accounts only)\n');
    await seed(admin);
    console.log('\nDone. Run "npm run verify:demo" to check the result.');
    return;
  }

  console.log('MIRA demo verification (read-only)\n');
  const ok = await verify(admin);
  console.log(ok ? '\nAll checks passed.' : '\nSome checks failed.');
  if (!ok) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof SeedError ? `Error: ${error.message}` : 'Unexpected error. No secrets were printed.');
  process.exitCode = 1;
});
