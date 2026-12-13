// Integration test: robot-link, start-session (mode "linked") and kiosk-session
// (start_linked_session) Edge Functions against the LOCAL Supabase stack.
//
// Prerequisites (local only):
//   npx supabase start
//   npx supabase functions serve --env-file <file with MIRA_PAIRING_CODE_SECRET=<64 hex>>
// Run:
//   node --test supabase/tests/functions/robot_link.integration.test.mjs
//
// Safety: refuses to run unless the API is on 127.0.0.1/localhost. Keys are read
// from `supabase status` at run time; nothing secret is stored in this file.
// The project disables email logins ([auth.email] enable_signup = false), so the
// test signs short-lived access tokens with the LOCAL stack's development JWT
// secret instead of signing in.
// Fixture accounts use a per-run suffix; `npx supabase db reset --local` removes them.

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
    body: JSON.stringify({ email: `it.${label}.${run.toLowerCase()}@example.test`, password: PASSWORD, email_confirm: true }),
  });
  const body = await res.json();
  assert.equal(res.status, 200, `create ${label}: ${JSON.stringify(body)}`);
  return body.id;
}

async function fn(name, token, body) {
  const res = await fetch(`${API}/functions/v1/${name}`, {
    method: "POST",
    headers: { apikey: ANON, ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch { /* empty body */ }
  return { status: res.status, body: json };
}

async function rpc(name, token) {
  const res = await fetch(`${API}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: ANON, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: "{}",
  });
  return res.json();
}

const ids = {};
const tokens = {};

// Remove exactly the rows this run created, so other local tests (pgTAP) start
// from the same data as before.
after(() => {
  const users = Object.values(ids);
  if (users.length === 0) return;
  const list = users.map((id) => `'${id}'`).join(", ");
  sql(`
    create temporary table it_patients as select id from public.patients where profile_id in (${list});
    create temporary table it_devices as select id from public.devices where profile_id in (${list});
    delete from public.robot_link_attempts where patient_id in (select id from it_patients);
    delete from public.robot_link_requests
      where device_id in (select id from it_devices) or consumed_by_patient_id in (select id from it_patients);
    delete from public.device_patient_links
      where device_id in (select id from it_devices) or patient_id in (select id from it_patients);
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
  `);
});

test("setup: synthetic therapist, two patients, two robots (MIRA and MIRA 2)", async () => {
  for (const label of ["therapist", "patientA", "patientB", "kioskA", "kioskB"]) ids[label] = await createUser(label);
  sql(`
    insert into public.profiles (id, full_name, role) values ('${ids.therapist}', 'IT Therapist', 'therapist');
    insert into public.profiles (id, full_name, role, must_change_password, temporary_password_expires_at, profile_completed_at)
      values ('${ids.patientA}', 'IT Patient A', 'patient', false, null, now()),
             ('${ids.patientB}', 'IT Patient B', 'patient', false, null, now());
    insert into public.profiles (id, full_name, role)
      values ('${ids.kioskA}', 'MIRA', 'kiosk'), ('${ids.kioskB}', 'MIRA', 'kiosk');
    insert into public.therapists (profile_id) values ('${ids.therapist}');
    insert into public.patients (profile_id, patient_code, condition_type, created_by_therapist_id)
      select p, c, 'stroke', (select id from public.therapists where profile_id = '${ids.therapist}')
      from (values ('${ids.patientA}'::uuid, 'P-A${run}'), ('${ids.patientB}'::uuid, 'P-B${run}')) v(p, c);
    insert into public.therapist_patients (therapist_id, patient_id)
      select t.id, pt.id from public.therapists t, public.patients pt
      where t.profile_id = '${ids.therapist}' and pt.profile_id in ('${ids.patientA}', '${ids.patientB}');
    insert into public.assignments (patient_id, therapist_id, exercise_id, sets, repetitions, frequency)
      select pt.id, t.id, e.id, 2, 5, 'Daily'
      from public.patients pt, public.therapists t, public.exercises e
      where pt.profile_id in ('${ids.patientA}', '${ids.patientB}') and t.profile_id = '${ids.therapist}' and e.code in ('E1', 'E3');
    insert into public.devices (profile_id, device_code, name)
      values ('${ids.kioskA}', 'IT-A-${run}', 'MIRA'), ('${ids.kioskB}', 'IT-B-${run}', 'MIRA 2');
  `);
  for (const label of ["patientA", "patientB", "kioskA", "kioskB"]) tokens[label] = localAccessToken(ids[label]);
});

let qrA;
let qrB;
let sessionId;

test("robot-link: authentication and account types", async () => {
  assert.equal((await fn("robot-link", null, { action: "request" })).status, 401);
  const wrong = await fn("robot-link", tokens.patientA, { action: "request" });
  assert.equal(wrong.status, 403);
  assert.equal(wrong.body.code, "not_kiosk");
  const extra = await fn("robot-link", tokens.kioskA, { action: "request", device_id: "x" });
  assert.equal(extra.status, 400, "unknown fields are rejected");
});

test("robot-link: the robot gets a QR once; a second within 20 s is rate limited", async () => {
  const first = await fn("robot-link", tokens.kioskA, { action: "request" });
  assert.equal(first.status, 200);
  assert.match(first.body.qr, /^MIRA-PAIR:1:[A-Za-z0-9_-]{43}$/);
  assert.equal(first.body.expires_in_seconds, 60);
  qrA = first.body.qr;
  const second = await fn("robot-link", tokens.kioskA, { action: "request" });
  assert.equal(second.status, 429);
  assert.ok(second.body.retry_after_seconds >= 1 && second.body.retry_after_seconds <= 20);
});

test("robot-link: preview shows 'MIRA' and changes nothing; bad QR codes get one generic message", async () => {
  const preview = await fn("robot-link", tokens.patientA, { action: "preview", qr: qrA });
  assert.equal(preview.status, 200);
  assert.deepEqual({ ...preview.body, correlation_id: undefined },
    { device_name: "MIRA", already_linked: false, moving: false, correlation_id: undefined });
  const garbage = await fn("robot-link", tokens.patientA, { action: "preview", qr: "https://example.com" });
  const unknown = await fn("robot-link", tokens.patientA, { action: "preview", qr: `MIRA-PAIR:1:${"A".repeat(43)}` });
  assert.equal(garbage.status, 400);
  assert.equal(unknown.status, 400);
  assert.equal(garbage.body.error, unknown.body.error, "malformed and unknown QR codes look the same");
});

test("robot-link: patient A links MIRA; the QR cannot be reused; a linked robot shows no QR", async () => {
  const claim = await fn("robot-link", tokens.patientA, { action: "claim", qr: qrA });
  assert.equal(claim.status, 200);
  assert.equal(claim.body.linked, true);
  assert.equal(claim.body.device_name, "MIRA");
  const reuse = await fn("robot-link", tokens.patientB, { action: "claim", qr: qrA });
  assert.equal(reuse.status, 400);
  assert.equal(reuse.body.code, "invalid_token");
  sql(`update public.robot_link_requests set created_at = now() - interval '30 seconds'
       where device_id = (select id from public.devices where profile_id = '${ids.kioskA}')`);
  const again = await fn("robot-link", tokens.kioskA, { action: "request" });
  assert.equal(again.status, 409);
  assert.equal(again.body.code, "already_linked");
});

test("read RPCs: home card and robot idle state (no patient details)", async () => {
  assert.deepEqual(await rpc("get_my_robot_link", tokens.patientA), { linked: true, device_name: "MIRA" });
  assert.deepEqual(await rpc("get_my_robot_link", tokens.patientB), { linked: false, device_name: null });
  assert.deepEqual(await rpc("get_my_robot_state", tokens.kioskA), { linked: true, device_name: "MIRA", session: "available" });
});

test("start: from the robot, then from the phone returns the same session", async () => {
  const extra = await fn("kiosk-session", tokens.kioskA, { action: "start_linked_session", session_id: "x" });
  assert.equal(extra.status, 400);
  const patient = await fn("kiosk-session", tokens.patientA, { action: "start_linked_session" });
  assert.equal(patient.status, 403, "patients cannot use the robot's start action");
  assert.equal(patient.body.code, "not_kiosk");
  assert.equal(sql(`select count(*) from public.rehab_sessions rs join public.patients p on p.id = rs.patient_id
                    where p.profile_id = '${ids.patientA}'`), "0", "and nothing was created");
  const robot = await fn("kiosk-session", tokens.kioskA, { action: "start_linked_session" });
  assert.equal(robot.status, 200);
  assert.equal(robot.body.created, true);
  assert.equal(robot.body.status, "active");
  sessionId = robot.body.session_id;
  const phone = await fn("start-session", tokens.patientA, { mode: "linked" });
  assert.equal(phone.status, 200);
  assert.equal(phone.body.created, false);
  assert.equal(phone.body.session_id, sessionId);
  assert.equal((await rpc("get_my_robot_state", tokens.kioskA)).session, "active");
  const plan = await rpc("get_my_active_kiosk_session", tokens.kioskA);
  assert.equal(plan.session_id, sessionId);
  assert.deepEqual(plan.exercises.map((e) => e.code), ["E1", "E3"]);
});

test("unlink is refused while the session runs", async () => {
  const res = await fn("robot-link", tokens.patientA, { action: "unlink" });
  assert.equal(res.status, 409);
  assert.equal(res.body.code, "session_running");
});

test("existing kiosk flow on a linked session: complete E1 2x5, skip E3, Finish Session", async () => {
  const send = (body) => fn("kiosk-session", tokens.kioskA, { session_id: sessionId, ...body });
  assert.equal((await send({ action: "start_exercise", sequence_number: 1 })).status, 200);
  assert.equal((await send({ action: "complete_exercise", sequence_number: 1, sets_completed: 2, repetitions_completed: 10 })).status, 200);
  assert.equal((await send({ action: "skip_exercise", sequence_number: 2 })).status, 200);
  assert.equal((await send({ action: "complete_session" })).status, 200);
  assert.equal(sql(`select status || ' ' || (completed_at is not null) from public.rehab_sessions where id = '${sessionId}'`), "completed true");
  assert.equal((await rpc("get_my_robot_state", tokens.kioskA)).session, "completed_today");
  const again = await fn("start-session", tokens.patientA, { mode: "linked" });
  assert.equal(again.status, 409);
  assert.equal(again.body.code, "already_completed_today");
});

test("unlink from the robot; then a linked start is refused", async () => {
  const res = await fn("robot-link", tokens.kioskA, { action: "unlink" });
  assert.equal(res.status, 200);
  assert.equal(res.body.unlinked, true);
  assert.deepEqual(await rpc("get_my_robot_link", tokens.patientA), { linked: false, device_name: null });
  const start = await fn("start-session", tokens.patientA, { mode: "linked" });
  assert.equal(start.status, 409);
  assert.equal(start.body.code, "not_linked");
});

test("move: patient B links MIRA 2, then scans MIRA and must confirm the move", async () => {
  qrB = (await fn("robot-link", tokens.kioskB, { action: "request" })).body.qr;
  assert.equal((await fn("robot-link", tokens.patientB, { action: "claim", qr: qrB })).status, 200);
  sql(`update public.robot_link_requests set created_at = least(created_at, now() - interval '30 seconds')
       where device_id = (select id from public.devices where profile_id = '${ids.kioskA}')`);
  const qr = (await fn("robot-link", tokens.kioskA, { action: "request" })).body.qr;
  const preview = await fn("robot-link", tokens.patientB, { action: "preview", qr });
  assert.equal(preview.body.moving, true);
  const unconfirmed = await fn("robot-link", tokens.patientB, { action: "claim", qr });
  assert.equal(unconfirmed.status, 409);
  assert.equal(unconfirmed.body.code, "move_confirmation_required");
  const moved = await fn("robot-link", tokens.patientB, { action: "claim", qr, confirm_move: true });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.moved, true);
  assert.deepEqual(await rpc("get_my_robot_link", tokens.patientB), { linked: true, device_name: "MIRA" });
  assert.deepEqual(await rpc("get_my_robot_state", tokens.kioskB), { linked: false, device_name: "MIRA 2", session: "none" });
});

test("start-session: the default pending flow is unchanged; other bodies are refused", async () => {
  const bad = await fn("start-session", tokens.patientA, { mode: "x" });
  assert.equal(bad.status, 400);
  const pending = await fn("start-session", tokens.patientA, {});
  assert.equal(pending.status, 200);
  assert.equal(pending.body.status, "pending");
});

test("function logs never contain a QR token", async () => {
  const logs = execFileSync("docker", ["logs", "supabase_edge_runtime_MIRA2"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  for (const qr of [qrA, qrB]) assert.ok(!logs.includes(qr.slice("MIRA-PAIR:1:".length)), "token not in logs");
  assert.ok(!logs.includes("MIRA-PAIR:1:"), "no QR payload in logs");
});
