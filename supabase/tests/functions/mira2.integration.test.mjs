// Integration test: MIRA2 Edge Functions (group-session, robot-lobby,
// face-enrollment, kiosk-session set attempts, navigation-request) against the
// LOCAL Supabase stack only.
//
// Prerequisites (local only):
//   npx supabase start
//   npx supabase functions serve --env-file supabase/functions/.env
//     (MIRA_PAIRING_CODE_SECRET and FACE_EMBEDDING_KEY; see docs/mira2/database.md)
// Run:
//   node --test supabase/tests/functions/mira2.integration.test.mjs
//
// Refuses to run unless the API is on 127.0.0.1/localhost. Keys come from
// `supabase status` at run time; nothing secret is stored here. Synthetic
// accounts with a per-run suffix; they are removed afterwards (triggers that
// forbid deletes are bypassed for the clean-up only, as the local superuser).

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

function localAccessToken(userId) {
  const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: userId, role: "authenticated", aud: "authenticated", iat: now, exp: now + 900 })}`;
  return `${unsigned}.${createHmac("sha256", status.JWT_SECRET).update(unsigned).digest("base64url")}`;
}
const sql = (statement) => execFileSync("docker", ["exec", "-i", DB_CONTAINER, "psql", "-U", "postgres", "-d", "postgres",
  "-v", "ON_ERROR_STOP=1", "-At"], { input: statement, encoding: "utf8" }).trim();

async function createUser(label) {
  const res = await fetch(`${API}/auth/v1/admin/users`, {
    method: "POST",
    headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json" },
    body: JSON.stringify({ email: `it2.${label}.${run.toLowerCase()}@example.test`, password: `It2-${run}-${Math.random()}`, email_confirm: true }),
  });
  const body = await res.json();
  assert.equal(res.status, 200, `create ${label}`);
  return body.id;
}

async function fn(name, who, body) {
  const res = await fetch(`${API}/functions/v1/${name}`, {
    method: "POST",
    headers: { apikey: ANON, Authorization: `Bearer ${tokens[who]}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, body: json };
}

const unit = (seed) => { const v = Array.from({ length: 128 }, (_, i) => Math.sin(seed * 3.3 + i)); const n = Math.hypot(...v); return v.map((x) => x / n); };
const ids = {};
const tokens = {};
const state = {};

after(() => {
  const users = Object.values(ids);
  if (users.length === 0) return;
  const list = users.map((id) => `'${id}'`).join(", ");
  sql(`
    set session_replication_role = replica;
    create temporary table p as select id from public.patients where profile_id in (${list});
    create temporary table d as select id from public.devices where profile_id in (${list});
    create temporary table s as select id from public.rehab_sessions where patient_id in (select id from p);
    delete from public.bout_scores where session_exercise_id in (select id from public.session_exercises where rehab_session_id in (select id from s));
    delete from public.set_attempts where session_exercise_id in (select id from public.session_exercises where rehab_session_id in (select id from s));
    delete from public.navigation_requests where patient_id in (select id from p);
    delete from public.staff_alerts where device_id in (select id from d);
    delete from public.patient_face_enrollment_events where patient_id in (select id from p);
    delete from public.patient_face_enrollments where patient_id in (select id from p);
    delete from public.robot_lobbies where device_id in (select id from d);
    delete from public.group_session_members where patient_id in (select id from p);
    delete from public.session_exercises where rehab_session_id in (select id from s);
    delete from public.rehab_sessions where id in (select id from s);
    delete from public.group_session_exercises where group_session_id in (select g.id from public.group_sessions g join public.therapists t on t.id = g.therapist_id where t.profile_id in (${list}));
    delete from public.group_sessions where therapist_id in (select id from public.therapists where profile_id in (${list}));
    delete from public.device_patient_links where patient_id in (select id from p);
    delete from public.assignments where patient_id in (select id from p);
    delete from public.therapist_patients where patient_id in (select id from p);
    delete from public.patients where id in (select id from p);
    delete from public.therapists where profile_id in (${list});
    delete from public.devices where id in (select id from d);
    delete from public.profiles where id in (${list});
    delete from auth.users where id in (${list});
  `);
});

test("setup: therapist, patients A/B/C, one robot", async () => {
  for (const label of ["therapist", "A", "B", "C", "kiosk"]) ids[label] = await createUser(label);
  sql(`
    insert into public.profiles (id, full_name, role) values ('${ids.therapist}', 'IT2 Therapist', 'therapist'), ('${ids.kiosk}', 'MIRA', 'kiosk');
    insert into public.profiles (id, full_name, role, must_change_password, profile_completed_at)
      select x, 'IT2 Patient', 'patient', false, now() from unnest(array['${ids.A}', '${ids.B}', '${ids.C}']::uuid[]) x;
    insert into public.therapists (profile_id) values ('${ids.therapist}');
    insert into public.patients (profile_id, patient_code, condition_type, created_by_therapist_id)
      select x, 'P-IT2' || n || '${run}', 'stroke', (select id from public.therapists where profile_id = '${ids.therapist}')
      from unnest(array['${ids.A}', '${ids.B}', '${ids.C}']::uuid[]) with ordinality u(x, n);
    insert into public.therapist_patients (therapist_id, patient_id)
      select t.id, pt.id from public.therapists t, public.patients pt
      where t.profile_id = '${ids.therapist}' and pt.profile_id in ('${ids.A}', '${ids.B}', '${ids.C}');
    insert into public.devices (profile_id, device_code, name) values ('${ids.kiosk}', 'IT2-${run}', 'MIRA');
  `);
  for (const label of Object.keys(ids)) tokens[label] = localAccessToken(ids[label]);
  state.patientA = sql(`select id from public.patients where profile_id = '${ids.A}'`);
  state.patientB = sql(`select id from public.patients where profile_id = '${ids.B}'`);
  state.today = sql(`select private.session_today_date()`);
  state.e1 = sql(`select id from public.exercises where code = 'E1'`);
});

test("group-session: therapist creates a 2-person group; patient lists it", async () => {
  const created = await fn("group-session", "therapist", { action: "create", name: "IT2 group",
    patient_ids: [state.patientA, state.patientB], scheduled_for: state.today,
    exercises: [{ exercise_id: state.e1, sets: 1, repetitions: 5, rest_seconds: 0 }] });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  state.group = created.body.group_session_id;
  const bad = await fn("group-session", "A", { action: "create", name: "x", patient_ids: [state.patientA, state.patientB],
    scheduled_for: state.today, exercises: [{ exercise_id: state.e1, sets: 1, repetitions: 5, rest_seconds: 0 }] });
  assert.equal(bad.status, 403);
  const mine = await fn("group-session", "A", { action: "list_mine" });
  assert.equal(mine.status, 200);
  assert.equal(mine.body.group_sessions[0].id, state.group);
  assert.equal(mine.body.group_sessions[0].member_count, 2);
});

test("robot-lobby: open, preview, join (idempotent, unrelated refused), state", async () => {
  const open = await fn("robot-lobby", "kiosk", { action: "open", kind: "group" });
  assert.equal(open.status, 200, JSON.stringify(open.body));
  assert.match(open.body.qr, /^MIRA-LOBBY:[A-Za-z0-9_-]{43}$/);
  state.qr = open.body.qr;
  const preview = await fn("robot-lobby", "A", { action: "preview", qr: state.qr });
  assert.equal(preview.body.groups[0].id, state.group);
  const a = await fn("robot-lobby", "A", { action: "join", qr: state.qr, kind: "group", group_session_id: state.group });
  assert.equal(a.status, 200);
  assert.equal(a.body.slot, "A");
  assert.equal(a.body.linked_count, 1);
  assert.equal(a.body.expected_count, 2);
  const again = await fn("robot-lobby", "A", { action: "join", qr: state.qr, kind: "group", group_session_id: state.group });
  assert.equal(again.body.already, true);
  const c = await fn("robot-lobby", "C", { action: "join", qr: state.qr, kind: "group", group_session_id: state.group });
  assert.equal(c.status, 404);
  assert.equal(c.body.code, "group_not_available");
  const b = await fn("robot-lobby", "B", { action: "join", qr: state.qr, kind: "group", group_session_id: state.group });
  assert.equal(b.body.lobby_status, "full");
  const mine = await fn("robot-lobby", "B", { action: "my_lobby" });
  assert.equal(mine.body.lobby.linked_count, 2);
  const st = await fn("robot-lobby", "kiosk", { action: "state" });
  assert.equal(st.body.status, "full");
  assert.equal(st.body.kind, "group");
  assert.equal(st.body.slots.length, 2);
  state.sessionA = st.body.slots.find((s) => s.slot === "A").session_id;
});

test("face-enrollment: consent, store (encrypted), participants decrypt only active", async () => {
  assert.equal((await fn("face-enrollment", "therapist", { action: "consent", patient_id: state.patientA })).body.status, "consented");
  state.embedding = unit(5);
  const stored = await fn("face-enrollment", "kiosk", { action: "store", patient_id: state.patientA, embedding: state.embedding,
    quality: { samples: 5, score: 0.9 }, model_version: "opencv-sface-2021dec" });
  assert.equal(stored.status, 200, JSON.stringify(stored.body));
  const notConsented = await fn("face-enrollment", "kiosk", { action: "store", patient_id: state.patientB, embedding: unit(6),
    model_version: "opencv-sface-2021dec" });
  assert.equal(notConsented.body.code, "no_consent");
  const raw = sql(`select octet_length(embedding_ciphertext) || ':' || octet_length(embedding_iv) from public.patient_face_enrollments where patient_id = '${state.patientA}'`);
  assert.equal(raw, "528:12");
  const parts = await fn("face-enrollment", "kiosk", { action: "participants" });
  const a = parts.body.participants.find((p) => p.patient_id === state.patientA);
  const b = parts.body.participants.find((p) => p.patient_id === state.patientB);
  assert.equal(a.status, "active");
  a.embeddings[0].forEach((x, i) => assert.ok(Math.abs(x - state.embedding[i]) < 1e-6));
  assert.equal(b.status, "none");
  assert.equal(b.embeddings, null);
  assert.ok(!("ciphertext" in a), "ciphertext never leaves the function");
  const patientView = await fn("face-enrollment", "A", { action: "status" });
  assert.equal(patientView.body.status, "active");
});

test("start + kiosk-session set attempt: provisional bout accepted by a verified finalize with no score", async () => {
  const start = await fn("robot-lobby", "kiosk", { action: "start" });
  assert.equal(start.status, 200);
  assert.equal(start.body.sessions.length, 2);
  assert.equal(start.body.sessions[0].exercises[0].code, "E1");
  assert.equal((await fn("kiosk-session", "kiosk", { action: "start_exercise", session_id: state.sessionA, sequence_number: 1 })).status, 200);
  const att = await fn("kiosk-session", "kiosk", { action: "start_set_attempt", session_id: state.sessionA, sequence_number: 1,
    set_number: 1, camera_source: "kinect_v2", assessment_mode: "full" });
  assert.equal(att.status, 200, JSON.stringify(att.body));
  assert.equal(att.body.attempt_number, 1);
  const bout = await fn("kiosk-session", "kiosk", { action: "record_bout_score", session_id: state.sessionA, sequence_number: 1,
    set_number: 1, bout_number: 1, scored: false, reason: "unavailable", set_attempt_id: att.body.attempt_id });
  assert.equal(bout.body.status, "provisional");
  const fin = await fn("kiosk-session", "kiosk", { action: "finalize_set_attempt", attempt_id: att.body.attempt_id,
    outcome: "verified", actual_reps: 5, predicted_exercise: "E1", confidence: 0.95, score_unavailable_reason: "scoring_unavailable" });
  assert.equal(fin.status, 200, JSON.stringify(fin.body));
  assert.equal(fin.body.accepted_bouts, 1);
  const again = await fn("kiosk-session", "kiosk", { action: "finalize_set_attempt", attempt_id: att.body.attempt_id,
    outcome: "wrong_exercise", actual_reps: 1 });
  assert.equal(again.body.already, true);
  assert.equal(again.body.outcome, "verified");
});

test("kiosk-session staff alert: robot raises (fixed kind only), therapist lists (group alert) and acknowledges, patient sees nothing", async () => {
  const rpc = async (who, name, args = {}) => {
    const res = await fetch(`${API}/rest/v1/rpc/${name}`, { method: "POST",
      headers: { apikey: ANON, Authorization: `Bearer ${tokens[who]}`, "Content-Type": "application/json" }, body: JSON.stringify(args) });
    return { status: res.status, body: await res.json() };
  };
  const bad = await fn("kiosk-session", "kiosk", { action: "raise_staff_alert", kind: "pain", session_id: state.sessionA,
    transcript: "my knee hurts" });
  assert.equal(bad.status, 400);
  assert.equal((await fn("kiosk-session", "A", { action: "raise_staff_alert", kind: "pain", session_id: state.sessionA })).body.code, "not_kiosk");
  const raised = await fn("kiosk-session", "kiosk", { action: "raise_staff_alert", kind: "pain", session_id: state.sessionA });
  assert.equal(raised.status, 200, JSON.stringify(raised.body));
  const alertId = raised.body.alert_id;
  const list = await rpc("therapist", "get_my_staff_alerts");
  assert.equal(list.status, 200);
  const mine = list.body.find((a) => a.alert_id === alertId);
  assert.equal(mine.kind, "pain");
  // Session A runs in the group: the robot cannot tell who spoke, so it is a group alert (no patient).
  assert.equal(mine.patient_name, null);
  assert.equal(mine.group_name, "IT2 group");
  assert.deepEqual((await rpc("A", "get_my_staff_alerts")).body, [], "patients get no alerts");
  assert.equal((await rpc("therapist", "acknowledge_staff_alert", { p_alert_id: alertId })).body.ok, true);
  assert.ok(!(await rpc("therapist", "get_my_staff_alerts")).body.some((a) => a.alert_id === alertId));
  // The robot's "Staff checked" acknowledges a second alert.
  const second = await fn("kiosk-session", "kiosk", { action: "raise_staff_alert", kind: "dizziness", session_id: state.sessionA });
  const ack = await fn("kiosk-session", "kiosk", { action: "acknowledge_staff_alert", alert_id: second.body.alert_id });
  assert.equal(ack.status, 200, JSON.stringify(ack.body));
  assert.equal(sql(`select count(*) from public.staff_alerts where id = '${second.body.alert_id}' and acknowledged_at is not null`), "1");
});

test("navigation-request: call, pending, simulated arrival, complete", async () => {
  sql(`insert into public.device_patient_links (device_id, patient_id, linked_by_profile_id)
       select d.id, '${state.patientA}', '${ids.A}' from public.devices d where d.profile_id = '${ids.kiosk}'`);
  const call = await fn("navigation-request", "A", { action: "call", location_label: "Room 3" });
  assert.equal(call.status, 200);
  const pending = await fn("navigation-request", "kiosk", { action: "pending" });
  assert.equal(pending.body.request.location_label, "Room 3");
  assert.equal(pending.body.request.simulated, true);
  const id = pending.body.request.id;
  assert.equal((await fn("navigation-request", "kiosk", { action: "mark_arrived", id })).body.request.status, "simulated_arrived");
  assert.equal((await fn("navigation-request", "kiosk", { action: "complete", id })).body.request.status, "completed");
  assert.equal((await fn("navigation-request", "C", { action: "call", location_label: "Room 3" })).body.code, "not_linked");
});

test("face-enrollment: no overwrite, therapist re-enroll, robot status, fresh template served at once", async () => {
  const again = await fn("face-enrollment", "kiosk", { action: "store", patient_id: state.patientA, embedding: unit(7),
    model_version: "opencv-sface-2021dec" });
  assert.equal(again.body.code, "already_enrolled");
  assert.equal((await fn("face-enrollment", "kiosk", { action: "status", patient_id: state.patientA })).body.status, "active");
  assert.equal((await fn("face-enrollment", "kiosk", { action: "status" })).body.code, "invalid_request");
  assert.equal((await fn("face-enrollment", "A", { action: "reenroll", patient_id: state.patientA })).body.code, "not_therapist");
  const re = await fn("face-enrollment", "therapist", { action: "reenroll", patient_id: state.patientA });
  assert.equal(re.status, 200, JSON.stringify(re.body));
  assert.equal(re.body.status, "consented");
  assert.equal((await fn("face-enrollment", "kiosk", { action: "status", patient_id: state.patientA })).body.status, "consented");
  state.embedding2 = unit(8);
  const stored = await fn("face-enrollment", "kiosk", { action: "store", patient_id: state.patientA, embedding: state.embedding2,
    quality: { samples: 6 }, model_version: "opencv-sface-2021dec" });
  assert.equal(stored.body.status, "active", JSON.stringify(stored.body));
  assert.ok(typeof stored.body.enrolled_at === "string");
  const parts = await fn("face-enrollment", "kiosk", { action: "participants" });
  const a = parts.body.participants.find((p) => p.patient_id === state.patientA);
  a.embeddings[0].forEach((x, i) => assert.ok(Math.abs(x - state.embedding2[i]) < 1e-6));
  assert.equal(sql(`select string_agg(event, ',' order by created_at) from public.patient_face_enrollment_events where patient_id = '${state.patientA}'`),
    "consent,store,reenroll,store");
});

test("function logs contain no lobby token and no embedding values", () => {
  const logs = execFileSync("docker", ["logs", "supabase_edge_runtime_MIRA2"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.ok(!logs.includes(state.qr.slice("MIRA-LOBBY:".length)), "token not in logs");
  for (const x of [...state.embedding.slice(0, 5), ...(state.embedding2 ?? []).slice(0, 5)]) assert.ok(!logs.includes(String(x)), "embedding value not in logs");
});
