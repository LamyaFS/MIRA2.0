// Integration test: kiosk-session record_bout_score (exercise check + AI
// estimate per bout of 5 repetitions) against the LOCAL Supabase stack, plus who
// can read the result through the REST API.
//
// Prerequisites (local only):
//   npx supabase start
//   npx supabase functions serve --env-file <file with MIRA_PAIRING_CODE_SECRET=<64 hex>>
// Run:
//   node --test supabase/tests/functions/bout_scores.integration.test.mjs
//
// Safety: refuses to run unless the API is on 127.0.0.1/localhost. Keys come
// from `supabase status`; tokens are signed with the LOCAL development secret.
// Fixture rows are removed afterwards.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { after, test } from "node:test";

import fixture from "../../../shared/fixtures/bout-scores.json" with { type: "json" };

const status = JSON.parse(execFileSync("npx supabase status -o json", { encoding: "utf8", shell: true, stdio: ["ignore", "pipe", "ignore"] }));
const API = status.API_URL;
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(API)) throw new Error(`Refusing to run against ${API}: local stack only`);
const ANON = status.ANON_KEY ?? status.PUBLISHABLE_KEY;
const SERVICE = status.SERVICE_ROLE_KEY ?? status.SECRET_KEY;
const DB_CONTAINER = "supabase_db_MIRA2";
const run = Date.now().toString(36).toUpperCase();
const PASSWORD = `It-${run}-${Math.random().toString(36).slice(2)}!`;
const SHA = "ab".repeat(32);

function token(userId) {
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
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
    body: JSON.stringify({ email: `it.bs.${label}.${run.toLowerCase()}@example.test`, password: PASSWORD, email_confirm: true }),
  });
  const body = await res.json();
  assert.equal(res.status, 200, `create ${label}: ${JSON.stringify(body)}`);
  return body.id;
}

async function record(who, body) {
  const res = await fetch(`${API}/functions/v1/kiosk-session`, {
    method: "POST",
    headers: { apikey: ANON, Authorization: `Bearer ${token(who)}`, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "record_bout_score", session_id: sessionId, sequence_number: 1, ...body }),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function readScores(who) {
  const res = await fetch(`${API}/rest/v1/bout_scores?select=set_number,bout_number,scored,model_kind,po_score,cf_score,total_score,low_confidence,not_scored_reason,detected_exercise&order=set_number,bout_number`, {
    headers: { apikey: ANON, Authorization: `Bearer ${token(who)}` },
  });
  return { status: res.status, rows: await res.json() };
}

const ids = {};
let sessionId;

after(() => {
  const users = Object.values(ids);
  if (users.length === 0) return;
  const list = users.map((id) => `'${id}'`).join(", ");
  sql(`
    set session_replication_role = replica; -- test cleanup only: scores are immutable by design
    create temporary table it_patients as select id from public.patients where profile_id in (${list});
    create temporary table it_devices as select id from public.devices where profile_id in (${list});
    delete from public.bout_scores where session_exercise_id in (select se.id from public.session_exercises se
      join public.rehab_sessions rs on rs.id = se.rehab_session_id where rs.patient_id in (select id from it_patients));
    delete from public.session_exercises where rehab_session_id in
      (select id from public.rehab_sessions where patient_id in (select id from it_patients));
    delete from public.rehab_sessions where patient_id in (select id from it_patients);
    delete from public.assignments where patient_id in (select id from it_patients);
    delete from public.therapist_patients where patient_id in (select id from it_patients);
    delete from public.patients where id in (select id from it_patients);
    delete from public.therapists where profile_id in (${list});
    delete from public.devices where id in (select id from it_devices);
    delete from public.profiles where id in (${list});
    delete from auth.users where id in (${list});
    set session_replication_role = origin;
  `);
});

test("setup: therapist, two patients, two robots; an active session on robot 1 for patient 1", async () => {
  for (const label of ["therapist", "patient", "patient2", "kiosk1", "kiosk2"]) ids[label] = await createUser(label);
  sql(`
    insert into public.profiles (id, full_name, role) values ('${ids.therapist}', 'IT BS Therapist', 'therapist');
    insert into public.profiles (id, full_name, role, must_change_password, temporary_password_expires_at, profile_completed_at)
      values ('${ids.patient}', 'IT BS Patient', 'patient', false, null, now()),
             ('${ids.patient2}', 'IT BS Patient 2', 'patient', false, null, now());
    insert into public.profiles (id, full_name, role) values ('${ids.kiosk1}', 'MIRA', 'kiosk'), ('${ids.kiosk2}', 'MIRA', 'kiosk');
    insert into public.therapists (profile_id) values ('${ids.therapist}');
    insert into public.patients (profile_id, patient_code, condition_type, created_by_therapist_id)
      select '${ids.patient}', 'P-BS${run}', 'stroke', id from public.therapists where profile_id = '${ids.therapist}';
    insert into public.patients (profile_id, patient_code, condition_type, created_by_therapist_id)
      select '${ids.patient2}', 'P-BT${run}', 'stroke', id from public.therapists where profile_id = '${ids.therapist}';
    insert into public.therapist_patients (therapist_id, patient_id)
      select t.id, pt.id from public.therapists t, public.patients pt
      where t.profile_id = '${ids.therapist}' and pt.profile_id = '${ids.patient}';
    insert into public.assignments (patient_id, therapist_id, exercise_id, sets, repetitions, frequency)
      select pt.id, t.id, (select id from public.exercises where code = 'E5'), 5, 10, 'Daily'
      from public.patients pt, public.therapists t where pt.profile_id = '${ids.patient}' and t.profile_id = '${ids.therapist}';
    insert into public.devices (profile_id, device_code, name, is_active)
      values ('${ids.kiosk1}', 'IT-BS-1-${run}', 'MIRA', true), ('${ids.kiosk2}', 'IT-BS-2-${run}', 'MIRA', true);
  `);
  sql(`set role service_role; select public.start_patient_session('${ids.patient}'); reset role;`);
  sessionId = sql(`select rs.id from public.rehab_sessions rs join public.patients pt on pt.id = rs.patient_id where pt.profile_id = '${ids.patient}'`);
  sql(`
    update public.rehab_sessions set device_id = (select id from public.devices where profile_id = '${ids.kiosk1}') where id = '${sessionId}';
    update public.rehab_sessions set status = 'active', started_at = now() where id = '${sessionId}';
    update public.session_exercises set status = 'active', started_at = now() where rehab_session_id = '${sessionId}';
  `);
});

test("the robot records scored and not-scored bouts; TS is computed by the database", async () => {
  const scored = await record(ids.kiosk1, { set_number: 1, bout_number: 1, scored: true, po: 12.34, cf: 27, model_sha256: SHA });
  assert.equal(scored.status, 200, JSON.stringify(scored.body));
  assert.equal(scored.body.already, false);
  const retry = await record(ids.kiosk1, { set_number: 1, bout_number: 1, scored: true, po: 1, cf: 1, model_sha256: SHA });
  assert.equal(retry.body.already, true, "a retry keeps the first result");
  const other = await record(ids.kiosk1, { set_number: 2, bout_number: 1, scored: false, reason: "different_exercise", detected_exercise: "E2" });
  assert.equal(other.status, 200, JSON.stringify(other.body));
  const not = await record(ids.kiosk1, { set_number: 2, bout_number: 2, scored: false, reason: "not_visible" });
  assert.equal(not.status, 200);
  assert.equal(sql(`select string_agg(set_number || '.' || bout_number || ':' || coalesce(total_score::text, not_scored_reason)
                    || coalesce('/' || detected_exercise, ''), ',' order by set_number, bout_number)
                    from public.bout_scores where session_exercise_id in
                    (select id from public.session_exercises where rehab_session_id = '${sessionId}')`),
    "1.1:39.3,2.1:different_exercise/E2,2.2:not_visible");
});

test("every kiosk body in the shared fixture is saved: MIRA15 (TS only, low confidence) and KIMORE", async () => {
  // Sets 3-5 (2 bouts each); the fixture order is MIRA15, MIRA15 low, KIMORE, not visible, different exercise.
  const slots = [[3, 1], [3, 2], [4, 1], [4, 2], [5, 1]];
  assert.equal(fixture.cases.length, slots.length);
  for (const [i, item] of fixture.cases.entries()) {
    const [set_number, bout_number] = slots[i];
    const res = await record(ids.kiosk1, { set_number, bout_number, ...item.body });
    assert.equal(res.status, 200, `${item.name}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.already, false, item.name);
  }
  const nulls = await record(ids.kiosk1, { set_number: 5, bout_number: 2, scored: true, po: null, cf: null, model_sha256: SHA });
  assert.equal(nulls.status, 400, "the 5 Dec body (MIRA15 sent as null PO/CF) is refused");
  assert.equal(nulls.body.code, "invalid_score");
});

test("invalid values, TS or chunks from the robot, a bout beyond the dose, and another robot are refused", async () => {
  const high = await record(ids.kiosk1, { set_number: 1, bout_number: 2, scored: true, po: 16, cf: 20, model_sha256: SHA });
  assert.equal(high.status, 400);
  const withTs = await record(ids.kiosk1, { set_number: 1, bout_number: 2, scored: true, po: 10, cf: 20, ts: 30, model_sha256: SHA });
  assert.equal(withTs.status, 400);
  const withChunks = await record(ids.kiosk1, { set_number: 1, bout_number: 2, scored: true, po: 10, cf: 20, chunks: 1, model_sha256: SHA });
  assert.equal(withChunks.status, 400);
  const beyond = await record(ids.kiosk1, { set_number: 1, bout_number: 3, scored: false, reason: "too_short" });
  assert.equal(beyond.status, 400, "10 repetitions = 2 bouts per set");
  assert.equal(beyond.body.code, "invalid_score");
  const assigned = await record(ids.kiosk1, { set_number: 1, bout_number: 2, scored: false, reason: "different_exercise", detected_exercise: "E5" });
  assert.equal(assigned.status, 400, "the detected exercise cannot be the assigned one");
  const old = await record(ids.kiosk1, { action: "record_set_score", set_number: 1, scored: false, reason: "too_short" });
  assert.equal(old.status, 400, "the per-set action is gone");
  const otherRobot = await record(ids.kiosk2, { set_number: 1, bout_number: 2, scored: false, reason: "too_short" });
  assert.equal(otherRobot.status, 404, "another robot's session is not available");
  const patient = await record(ids.patient, { set_number: 1, bout_number: 2, scored: false, reason: "too_short" });
  assert.equal(patient.status, 403);
});

const reportColumns = (rows) => rows.map((r) => [r.set_number, r.bout_number, r.scored, r.total_score, r.low_confidence,
  r.not_scored_reason, r.detected_exercise]);

test("reading: the therapist and the patient (own session) see the bouts; another patient and the robot see none", async () => {
  const therapist = await readScores(ids.therapist);
  assert.equal(therapist.status, 200);
  assert.deepEqual(
    therapist.rows.map((r) => [r.set_number, r.bout_number, r.model_kind, r.po_score, r.cf_score, r.total_score, r.low_confidence,
      r.not_scored_reason, r.detected_exercise]),
    [
      [1, 1, "kimore", 12.3, 27, 39.3, false, null, null], // an older kiosk: PO + CF without "model"
      [2, 1, null, null, null, null, false, "different_exercise", "E2"],
      [2, 2, null, null, null, null, false, "not_visible", null],
      [3, 1, "mira15", null, null, 37.4, false, null, null],
      [3, 2, "mira15", null, null, 21.3, true, null, null],
      [4, 1, "kimore", 12.3, 27.4, 39.7, false, null, null],
      [4, 2, null, null, null, null, false, "not_visible", null],
      [5, 1, null, null, null, null, false, "different_exercise", "E2"],
    ]);
  // The patient reads the same bouts of their own session (the session report, 20261206120000).
  const patient = await readScores(ids.patient);
  assert.equal(patient.status, 200);
  assert.equal(patient.rows.length, 8);
  assert.deepEqual(reportColumns(patient.rows), reportColumns(therapist.rows));
  for (const who of ["patient2", "kiosk1"]) {
    const res = await readScores(ids[who]);
    assert.equal(res.status, 200, who);
    assert.deepEqual(res.rows, [], who);
  }
});
