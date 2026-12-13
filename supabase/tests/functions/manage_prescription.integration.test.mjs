// Integration test: manage-prescription Edge Function (dose: sets, repetitions
// per set, rest between sets) against the LOCAL Supabase stack.
//
// Prerequisites (local only):
//   npx supabase start
//   npx supabase functions serve --env-file <file with MIRA_PAIRING_CODE_SECRET=<64 hex>>
// Run:
//   node --test supabase/tests/functions/manage_prescription.integration.test.mjs
//
// Safety: refuses to run unless the API is on 127.0.0.1/localhost. Keys are read
// from `supabase status` at run time; nothing secret is stored in this file.
// Access tokens are signed with the LOCAL stack's development JWT secret (email
// logins are disabled in this project). Fixture rows are removed afterwards.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { after, test } from "node:test";

const status = JSON.parse(execFileSync("npx supabase status -o json", { encoding: "utf8", shell: true, stdio: ["ignore", "pipe", "ignore"] }));
const API = status.API_URL;
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(API)) throw new Error(`Refusing to run against ${API}: local stack only`);
const ANON = status.ANON_KEY ?? status.PUBLISHABLE_KEY;
const SERVICE = status.SERVICE_ROLE_KEY ?? status.SECRET_KEY;
const DB_CONTAINER = "supabase_db_MIRA2";

const run = Date.now().toString(36).toUpperCase();
const PASSWORD = `It-${run}-${Math.random().toString(36).slice(2)}!`;

function localAccessToken(userId) {
  const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: userId, role: "authenticated", aud: "authenticated", iat: now, exp: now + 900 })}`;
  return `${unsigned}.${createHmac("sha256", status.JWT_SECRET).update(unsigned).digest("base64url")}`;
}

function sql(statement) {
  return execFileSync("docker", ["exec", "-i", DB_CONTAINER, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-At"],
    { input: statement, encoding: "utf8" }).trim();
}

async function createUser(label) {
  const res = await fetch(`${API}/auth/v1/admin/users`, {
    method: "POST",
    headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json" },
    body: JSON.stringify({ email: `it.rx.${label}.${run.toLowerCase()}@example.test`, password: PASSWORD, email_confirm: true }),
  });
  const body = await res.json();
  assert.equal(res.status, 200, `create ${label}: ${JSON.stringify(body)}`);
  return body.id;
}

async function rx(token, body) {
  const res = await fetch(`${API}/functions/v1/manage-prescription`, {
    method: "POST",
    headers: { apikey: ANON, ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch { /* empty body */ }
  return { status: res.status, body: json };
}

const ids = {};
const tokens = {};
let patientId;
const exercise = (code) => sql(`select id from public.exercises where code = '${code}'`);
const active = (code) =>
  sql(`select sets || '/' || repetitions || '/' || rest_seconds || '/' || coalesce(frequency, 'null')
       from public.assignments a join public.exercises e on e.id = a.exercise_id
       where a.patient_id = '${patientId}' and e.code = '${code}' and a.is_active`);

after(() => {
  const users = Object.values(ids);
  if (users.length === 0) return;
  const list = users.map((id) => `'${id}'`).join(", ");
  sql(`
    create temporary table it_patients as select id from public.patients where profile_id in (${list});
    delete from public.assignments where patient_id in (select id from it_patients);
    delete from public.therapist_patients where patient_id in (select id from it_patients);
    delete from public.patients where id in (select id from it_patients);
    delete from public.therapists where profile_id in (${list});
    delete from public.profiles where id in (${list});
    delete from auth.users where id in (${list});
  `);
});

test("setup: a therapist linked to a patient, and an unlinked therapist", async () => {
  for (const label of ["therapist", "other", "patient"]) ids[label] = await createUser(label);
  sql(`
    insert into public.profiles (id, full_name, role) values
      ('${ids.therapist}', 'IT Rx Therapist', 'therapist'), ('${ids.other}', 'IT Rx Other', 'therapist');
    insert into public.profiles (id, full_name, role, must_change_password, temporary_password_expires_at, profile_completed_at)
      values ('${ids.patient}', 'IT Rx Patient', 'patient', false, null, now());
    insert into public.therapists (profile_id) values ('${ids.therapist}'), ('${ids.other}');
    insert into public.patients (profile_id, patient_code, condition_type, created_by_therapist_id)
      select '${ids.patient}', 'P-RX${run}', 'lower_back_pain', id from public.therapists where profile_id = '${ids.therapist}';
    insert into public.therapist_patients (therapist_id, patient_id)
      select t.id, pt.id from public.therapists t, public.patients pt
      where t.profile_id = '${ids.therapist}' and pt.profile_id = '${ids.patient}';
  `);
  patientId = sql(`select id from public.patients where profile_id = '${ids.patient}'`);
  for (const [label, id] of Object.entries(ids)) tokens[label] = localAccessToken(id);
});

test("create: Standard 2 x 10 with 30 s rest is stored, with no frequency", async () => {
  const res = await rx(tokens.therapist, {
    action: "create", patient_id: patientId, exercise_id: exercise("E1"), sets: 2, repetitions: 10, rest_seconds: 30,
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.ok, true);
  assert.equal(active("E1"), "2/10/30/null");
});

test("ranges are enforced by the Edge Function: sets 1-5, reps 1-30, rest 0-180", async () => {
  const base = { action: "create", patient_id: patientId, exercise_id: exercise("E2"), sets: 2, repetitions: 10, rest_seconds: 30 };
  for (const [change, message] of [
    [{ sets: 6 }, /Sets must be a whole number between 1 and 5/],
    [{ sets: 0 }, /Sets must be a whole number between 1 and 5/],
    [{ repetitions: 31 }, /between 1 and 30/],
    [{ rest_seconds: 181 }, /between 0 and 180/],
    [{ rest_seconds: -1 }, /between 0 and 180/],
    [{ rest_seconds: undefined }, /between 0 and 180/],
  ]) {
    const res = await rx(tokens.therapist, { ...base, ...change });
    assert.equal(res.status, 400, JSON.stringify(change));
    assert.match(res.body.error, message, JSON.stringify(change));
  }
  assert.equal(active("E2"), "", "nothing was created");
});

test("bounds are accepted: 1 x 1 with no rest, and 5 x 30 with 180 s", async () => {
  const low = await rx(tokens.therapist, {
    action: "create", patient_id: patientId, exercise_id: exercise("E2"), sets: 1, repetitions: 1, rest_seconds: 0,
  });
  assert.equal(low.status, 200, JSON.stringify(low.body));
  const high = await rx(tokens.therapist, {
    action: "create", patient_id: patientId, exercise_id: exercise("E3"), sets: 5, repetitions: 30, rest_seconds: 180,
  });
  assert.equal(high.status, 200, JSON.stringify(high.body));
  assert.equal(active("E3"), "5/30/180/null");
});

test("the retired frequency field is rejected", async () => {
  const res = await rx(tokens.therapist, {
    action: "create", patient_id: patientId, exercise_id: exercise("E5"), sets: 2, repetitions: 10, rest_seconds: 30, frequency: "Daily",
  });
  assert.equal(res.status, 400);
  assert.equal(active("E5"), "");
});

test("replace: no_change, then a new rest (history kept)", async () => {
  const id = sql(`select a.id from public.assignments a join public.exercises e on e.id = a.exercise_id
                  where a.patient_id = '${patientId}' and e.code = 'E1' and a.is_active`);
  const same = await rx(tokens.therapist, { action: "replace", assignment_id: id, sets: 2, repetitions: 10, rest_seconds: 30 });
  assert.equal(same.status, 409);
  assert.match(same.body.error, /has not changed/);
  const changed = await rx(tokens.therapist, { action: "replace", assignment_id: id, sets: 2, repetitions: 10, rest_seconds: 45 });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.equal(active("E1"), "2/10/45/null");
  assert.equal(sql(`select is_active || '/' || rest_seconds from public.assignments where id = '${id}'`), "false/30");
  const bad = await rx(tokens.therapist, { action: "replace", assignment_id: changed.body.assignment_id, sets: 9, repetitions: 10, rest_seconds: 45 });
  assert.equal(bad.status, 400);
});

test("only the patient's own therapist; authentication required", async () => {
  const other = await rx(tokens.other, {
    action: "create", patient_id: patientId, exercise_id: exercise("E5"), sets: 2, repetitions: 10, rest_seconds: 30,
  });
  assert.equal(other.status, 403);
  const anonymous = await rx(null, {
    action: "create", patient_id: patientId, exercise_id: exercise("E5"), sets: 2, repetitions: 10, rest_seconds: 30,
  });
  assert.equal(anonymous.status, 401);
});

test("deactivate still works", async () => {
  const id = sql(`select a.id from public.assignments a join public.exercises e on e.id = a.exercise_id
                  where a.patient_id = '${patientId}' and e.code = 'E3' and a.is_active`);
  const res = await rx(tokens.therapist, { action: "deactivate", assignment_id: id });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(active("E3"), "");
});
