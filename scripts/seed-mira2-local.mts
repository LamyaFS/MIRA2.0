// MIRA 2.0 — LOCAL-ONLY demo seed (synthetic data, no real patients).
//
//   node scripts/seed-mira2-local.mts
//
// Creates or repairs, on the LOCAL Supabase stack only:
//   * 1 therapist, 3 onboarded patients (A, B, C) linked to that therapist
//   * 1 kiosk/robot account + device "MIRA" (no robot-link row: a robot links one
//     patient at a time; link via the existing QR robot-link flow for navigation demos)
//   * prescriptions (assignments) for each patient
//   * for today (app day, Asia/Dubai): a 2-patient group (A, B) and a 3-patient group (A, B, C)
//
// SAFETY
// * Refuses to run unless SUPABASE_URL (or the `supabase status` API URL) is
//   http://127.0.0.1:<port> or http://localhost:<port>.
// * The service-role key is read from `npx supabase status` (local stack) or
//   SUPABASE_SERVICE_ROLE_KEY; it is never printed.
// * Fixed local-only demo passwords (documented in docs/mira2/database.md);
//   never reuse them on the hosted project.
// * Idempotent: re-running never duplicates accounts, rows, prescriptions or groups.

import { execFileSync } from 'node:child_process';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const PASSWORD = 'Mira2-Local-Demo!';
const THERAPIST = { email: 'mira2.therapist@example.com', fullName: 'Dr. Lina Demo' };
const PATIENTS = [
  { key: 'A', email: 'mira2.patient.a@example.com', fullName: 'Patient A Demo', condition: 'lower_back_pain' },
  { key: 'B', email: 'mira2.patient.b@example.com', fullName: 'Patient B Demo', condition: 'stroke' },
  { key: 'C', email: 'mira2.patient.c@example.com', fullName: 'Patient C Demo', condition: 'parkinsons' },
] as const;
const KIOSK = { email: 'mira2.kiosk@example.com', fullName: 'MIRA', deviceCode: 'MIRA2-LOCAL-01', deviceName: 'MIRA' };
const ASSIGNMENTS = [
  { code: 'E1', sets: 2, repetitions: 5, frequency: 'Daily', rest_seconds: 30 },
  { code: 'E3', sets: 2, repetitions: 5, frequency: 'Daily', rest_seconds: 30 },
];
const GROUPS = [
  { name: 'Morning pair', members: ['A', 'B'], exercises: [{ code: 'E1', sets: 2, repetitions: 5, rest_seconds: 30 }] },
  { name: 'Afternoon trio', members: ['A', 'B', 'C'], exercises: [
    { code: 'E1', sets: 1, repetitions: 5, rest_seconds: 30 },
    { code: 'E3', sets: 1, repetitions: 5, rest_seconds: 30 },
  ] },
];

function fail(message: string): never {
  console.error(`ERROR: ${message}`);
  process.exit(1);
}
const ok = (label: string, what: string) => console.log(`  ${label}: ${what}`);

function localConfig(): { url: string; key: string } {
  let url = process.env.SUPABASE_URL;
  let key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    const status = JSON.parse(execFileSync('npx supabase status -o json', {
      encoding: 'utf8', shell: true, stdio: ['ignore', 'pipe', 'ignore'],
    }));
    url ??= status.API_URL;
    key ??= status.SERVICE_ROLE_KEY ?? status.SECRET_KEY;
  }
  if (!url || !key) fail('Local stack not found. Run `npx supabase start` first.');
  const host = new URL(url).hostname;
  if (host !== '127.0.0.1' && host !== 'localhost') fail(`Refusing to seed ${host}: local stack only.`);
  return { url, key };
}

async function ensureUser(admin: SupabaseClient, email: string): Promise<string> {
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) fail(`List users: ${error.message}`);
    const found = data.users.find((u) => u.email === email);
    if (found) {
      ok(email, 'auth user exists');
      return found.id;
    }
    if (data.users.length < 200) break;
  }
  const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
  if (error || !data.user) fail(`Create ${email}: ${error?.message}`);
  ok(email, 'auth user created');
  return data.user.id;
}

async function single<T>(query: PromiseLike<{ data: T | null; error: { message: string } | null }>, label: string): Promise<T | null> {
  const { data, error } = await query;
  if (error) fail(`${label}: ${error.message}`);
  return data;
}

async function main() {
  const { url, key } = localConfig();
  const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  console.log(`Seeding MIRA 2.0 demo data on ${new URL(url).host} (local)`);

  // Therapist
  const therapistUser = await ensureUser(admin, THERAPIST.email);
  if (!(await single(admin.from('profiles').select('id').eq('id', therapistUser).maybeSingle(), 'Read therapist profile'))) {
    await single(admin.from('profiles').insert({ id: therapistUser, full_name: THERAPIST.fullName, role: 'therapist' }), 'Create therapist profile');
  }
  let therapist = await single(admin.from('therapists').select('id').eq('profile_id', therapistUser).maybeSingle(), 'Read therapist');
  if (!therapist) therapist = await single(admin.from('therapists').insert({ profile_id: therapistUser }).select('id').single(), 'Create therapist');
  const therapistId = (therapist as { id: string }).id;

  // Exercises
  const exercises = await single(admin.from('exercises').select('id, code').eq('is_active', true), 'Read exercises') as { id: string; code: string }[];
  const exerciseId = (code: string) => exercises.find((e) => e.code === code)?.id ?? fail(`Exercise ${code} missing`);

  // Patients
  const patientIds: Record<string, string> = {};
  for (const p of PATIENTS) {
    const userId = await ensureUser(admin, p.email);
    const profile = await single(admin.from('profiles').select('role').eq('id', userId).maybeSingle(), 'Read patient profile') as { role: string } | null;
    if (!profile) {
      const { error } = await admin.rpc('provision_patient_account', {
        p_auth_user_id: userId, p_therapist_profile_id: therapistUser, p_full_name: p.fullName, p_condition_type: p.condition,
      });
      if (error) fail(`Provision patient ${p.key}: ${error.message}`);
    } else if (profile.role !== 'patient') fail(`${p.email} is not a patient account`);
    await single(admin.from('profiles').update({
      must_change_password: false, temporary_password_expires_at: null, profile_completed_at: new Date().toISOString(),
    }).eq('id', userId).is('profile_completed_at', null), 'Complete onboarding');
    await single(admin.from('profiles').update({ must_change_password: false, temporary_password_expires_at: null })
      .eq('id', userId).eq('must_change_password', true), 'Clear temporary password');
    const patient = await single(admin.from('patients').select('id').eq('profile_id', userId).single(), 'Read patient') as { id: string };
    patientIds[p.key] = patient.id;
    const link = await single(admin.from('therapist_patients').select('id').eq('therapist_id', therapistId)
      .eq('patient_id', patient.id).eq('is_active', true).maybeSingle(), 'Read link');
    if (!link) await single(admin.from('therapist_patients').insert({ therapist_id: therapistId, patient_id: patient.id }), 'Link patient');
    for (const a of ASSIGNMENTS) {
      const existing = await single(admin.from('assignments').select('id').eq('patient_id', patient.id)
        .eq('exercise_id', exerciseId(a.code)).eq('is_active', true).maybeSingle(), 'Read assignment');
      if (!existing) {
        await single(admin.from('assignments').insert({
          patient_id: patient.id, therapist_id: therapistId, exercise_id: exerciseId(a.code),
          sets: a.sets, repetitions: a.repetitions, frequency: a.frequency, rest_seconds: a.rest_seconds,
        }), `Create assignment ${a.code}`);
      }
    }
    ok(`Patient ${p.key}`, 'onboarded, linked, prescriptions E1+E3');
  }

  // Kiosk / robot
  const kioskUser = await ensureUser(admin, KIOSK.email);
  if (!(await single(admin.from('profiles').select('id').eq('id', kioskUser).maybeSingle(), 'Read kiosk profile'))) {
    await single(admin.from('profiles').insert({ id: kioskUser, full_name: KIOSK.fullName, role: 'kiosk' }), 'Create kiosk profile');
  }
  let device = await single(admin.from('devices').select('id').eq('profile_id', kioskUser).maybeSingle(), 'Read device');
  if (!device) {
    device = await single(admin.from('devices').insert({ profile_id: kioskUser, device_code: KIOSK.deviceCode, name: KIOSK.deviceName })
      .select('id').single(), 'Create device');
  }
  const deviceId = (device as { id: string }).id;
  ok("Robot", `device ${KIOSK.deviceCode} ready (id hidden; ${deviceId ? "ok" : "missing"})`);

  // Groups for today (app day)
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai' }).format(new Date());
  for (const g of GROUPS) {
    const existing = await single(admin.from('group_sessions').select('id').eq('therapist_id', therapistId).eq('name', g.name)
      .eq('scheduled_for', today).neq('status', 'cancelled').limit(1), 'Read groups') as { id: string }[];
    if (existing.length > 0) {
      ok(`Group "${g.name}"`, `already scheduled for ${today}`);
      continue;
    }
    const { data, error } = await admin.rpc('create_group_session', {
      p_caller_profile_id: therapistUser, p_name: g.name, p_patient_ids: g.members.map((m) => patientIds[m]),
      p_scheduled_for: today,
      p_exercises: g.exercises.map((e) => ({ exercise_id: exerciseId(e.code), sets: e.sets, repetitions: e.repetitions, rest_seconds: e.rest_seconds })),
    });
    if (error || !data?.ok) fail(`Create group ${g.name}: ${error?.message ?? data?.code}`);
    ok(`Group "${g.name}"`, `created for ${today} (${g.members.length} patients)`);
  }
  console.log('Done.');
}

await main();
