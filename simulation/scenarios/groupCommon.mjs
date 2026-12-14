// Shared body of the two- and three-patient group scenarios (DEVELOPMENT SIMULATION).

import { createPatient, exerciseIds, KIOSK, SIM_PASSWORD, THERAPIST } from '../lib/accounts.mjs';
import { checkFinishedSession, checkPatientView, checkTherapistView, sessionRecords } from '../lib/checks.mjs';
import { createGroup, driveGroup, identifyAll, joinLobby, standInRow } from '../lib/group.mjs';
import { pose } from '../lib/runner.mjs';
import { fn, signIn } from '../lib/supa.mjs';

const NAMES = ['Badr', 'Celia', 'Dana'];
const ROW = { 2: [-0.55, 0.65], 3: [-0.75, 0.0, 0.9] };
const PACE = { 2: [1.0, 1.7], 3: [1.0, 1.4, 1.9] };

export async function groupScenario(run, size) {
  const runId = run.id.slice(11, 19).replace(/-/g, '');
  let therapist, exercises, group;
  const patients = [];

  await run.step('Therapist signs in and registers synthetic patients', async () => {
    therapist = await signIn(THERAPIST.email, SIM_PASSWORD);
    for (const label of NAMES.slice(0, size)) {
      patients.push(await createPatient(therapist.token, { label, runId }, (m) => run.log(m)));
    }
    run.check(`${size} synthetic patients registered`, patients.length === size);
  });
  await run.step('Therapist records consent and schedules the group', async () => {
    exercises = await exerciseIds();
    group = await createGroup(run, therapist.token, patients, exercises, { name: `SIM group of ${size} ${runId}`, codes: ['E1', 'E5'] });
    for (const p of patients) {
      const mine = await fn(p.token, 'group-session', { action: 'list_mine' });
      const sees = JSON.stringify(mine.data ?? {}).includes(group.id);
      run.check(`${p.label} app: sees the scheduled group`, mine.ok && sees);
    }
  });
  await run.step('Dashboard: MIRA opens the group lobby (shared QR)', async () => {
    await run.resetWorld();
    await run.open();
    await run.signInKiosk(KIOSK.email, SIM_PASSWORD);
    await run.shot('home');
    await run.click(/^Group session/);
    await run.until(() => run.qr.lobby, { what: 'lobby QR', timeout: 30000 });
    await run.waitText(/Scan the QR code|of \d/);
    await run.wait(1500);
    run.check('Empty lobby text (no "0 of 0")', !/\b0 of 0\b/.test(await run.text()));
    await run.shot('lobby-0');
  });
  await run.step(`Phones join one by one (0 → ${size})`, async () => {
    for (const [i, p] of patients.entries()) {
      await run.wait(2500);
      const j = await joinLobby(run, p, group.id);
      p.slot = j?.slot;
      await run.waitText(new RegExp(`${i + 1} of ${size}`), 20000).catch(() => run.issue(`Lobby did not show "${i + 1} of ${size}"`));
      await run.shot(`lobby-${i + 1}`);
    }
    const again = await fn(patients[0].token, 'robot-lobby', { action: 'join', qr: run.qr.lobby, kind: 'group', group_session_id: group.id });
    run.check('Duplicate scan by the same phone is harmless', again.ok && again.data?.already === true, again.data?.code ?? '');
    const text = await run.text();
    run.check('Lobby shows no clinical information', !/score|%|diagnos|stroke|parkinson/i.test(text.replace(/DEVELOPMENT SIMULATION[^\n]*\n[^\n]*/, '')));
  });
  // Simulated people: one per patient, standing in a row. Labels as on screen.
  const people = patients.map((p, i) => ({ id: `G${i + 1}`, label: `Patient ${p.slot}`, x: ROW[size][i], pace: PACE[size][i], patient: p }));
  await run.step('Everyone steps in; staff confirm each person', async () => {
    await standInRow(run, people); // orientation check (one person) happens while the lobby is open
    await run.wait(1500);
    await run.click(/^Continue/);
    await identifyAll(run, people);
  });
  await run.step('Group exercises: same exercise, different speeds', async () => {
    const result = await driveGroup(run, { exercises, people });
    run.check('Group session reached the completion screen', result.completed);
    run.check('Shared completion screen shows no clinical scores', !/score|\d+\s*%/i.test(result.text.replace(/DEVELOPMENT SIMULATION[^\n]*\n[^\n]*/, '')));
    await run.wait(3000);
    await run.tryClick(/^Finish/);
    await run.wait(2000);
    await run.shot('after-finish');
  });
  await run.step('Results saved separately per patient', async () => {
    const records = [];
    for (const p of patients) records.push(await checkFinishedSession(run, p.label, p, { exerciseCount: 2 }));
    const ids = records.map((r) => r.session?.id);
    run.check('One separate session per patient', new Set(ids).size === size && ids.every(Boolean));
    run.check('All sessions belong to the same group', records.every((r) => r.session?.group_session_id === group.id));
    const attemptOwners = records.map((r) => new Set(r.exercises.map((e) => e.id)));
    const crossed = records.some((r, i) => r.attempts.some((a) => attemptOwners.some((o, j) => j !== i && o.has(a.session_exercise_id))));
    run.check('No set attempt or score attached to another patient', !crossed);
    for (const p of patients) await checkPatientView(run, p.label, p, patients.filter((o) => o !== p));
    await checkTherapistView(run, therapist.token, patients);
    for (const [i, r] of records.entries()) {
      const reps = r.exercises.map((e) => e.repetitions_completed).join('/');
      run.log(`${patients[i].label} (pace ×${PACE[size][i]}): reps per exercise ${reps}, ${r.attempts.length} set attempts, ${r.bouts.filter((b) => b.status === 'accepted').length} accepted synthetic bouts`);
    }
    void sessionRecords;
  });
  for (const p of people) await pose({ cmd: 'leave', id: p.id }).catch(() => {});
}
