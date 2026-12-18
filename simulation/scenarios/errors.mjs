// Scenario 5: Error and recovery (DEVELOPMENT SIMULATION). Each part uses new
// synthetic patients. Everything goes through the real dashboard, functions
// and database; only the people/camera and the recognition/scores are simulated.
//
//  A  individual: missing joints, wrong exercise -> Watch Demonstration ->
//     Repeat Set, completion blocked while an attempt is open, background
//     person, wrong exercise -> Continue Without Score, late-arriving score
//  B  Kinect disconnected: clear message, no session or exercise can start;
//     everything continues when it is plugged in again
//  C  session cancellation (End Session)
//  D  group: unauthorized participant, duplicate scan, identity loss and
//     recovery, dashboard reload during the session, End Session

import { createPatient, exerciseIds, KIOSK, SIM_PASSWORD, THERAPIST } from '../lib/accounts.mjs';
import { sessionRecords } from '../lib/checks.mjs';
import { createGroup, driveGroup, identifyAll, joinLobby, standInRow } from '../lib/group.mjs';
import { driveSession, enterAndCalibrate } from '../lib/individual.mjs';
import { pose, poseGet } from '../lib/runner.mjs';
import { adminRest, fn, rest, signIn } from '../lib/supa.mjs';
import { linkAndStart, prescribe } from './individual.mjs';

export const title = 'Error and recovery';

const setNumber = (text) => Number(text.match(/Set (\d+) of \d+/)?.[1] ?? 0);

async function newIndividual(run, therapist, exercises, label, runId, prescription) {
  const patient = await createPatient(therapist.token, { label, runId }, (m) => run.log(m));
  await prescribe(run, therapist.token, patient, exercises, prescription);
  return patient;
}

async function toIndividualLink(run) {
  if (!/Choose how MIRA works today/.test(await run.text())) {
    await run.tryClick(/^Finish|^Return to Start|^Modes|^Back$/);
    await run.waitText(/Choose how MIRA works today/, 30000);
  }
  run.qr.link = null;
  await run.click(/^Individual session/);
  await run.wait(1500);
  if (/Today's session is complete/.test(await run.text())) {
    // Still linked to the previous patient (finished today): staff unlink it.
    run.log('MIRA is still linked to the previous patient: staff unlink it (admin menu, PIN)');
    await run.shot('still-linked-previous-patient');
    await run.staffUnlink();
    if (!/Link MIRA to your phone|Scan to link/i.test(await run.text())) {
      await run.tryClick(/^Modes|^Back$/);
      await run.waitText(/Choose how MIRA works today/, 30000).catch(() => {});
      await run.tryClick(/^Individual session/);
    }
  }
  await run.waitText(/Link MIRA to your phone|Scan to link/i);
}

export async function run(run) {
  const runId = run.id.slice(11, 19).replace(/-/g, '');
  const therapist = await signIn(THERAPIST.email, SIM_PASSWORD);
  const kiosk = await signIn(KIOSK.email, SIM_PASSWORD);
  const exercises = await exerciseIds();

  await run.step('Dashboard: MIRA signs in', async () => {
    await run.resetWorld();
    await run.open();
    await run.signInKiosk(KIOSK.email, SIM_PASSWORD);
  });

  // ------------------------------------------------------------------ A
  let a;
  await run.step('A. Individual session with errors: setup', async () => {
    a = await newIndividual(run, therapist, exercises, 'Farah', runId, { codes: ['E1', 'E5'], sets: 2, reps: 5, rest_seconds: 10 });
    await toIndividualLink(run);
    await linkAndStart(run, a);
    await enterAndCalibrate(run, 'A1', 0);
  });
  await run.step('A. Missing joints, wrong exercise, repeat, background person, continue without score', async () => {
    // Exercises run in the session's order (by code here: Arm Lift E1, then Squat E5).
    //  first exercise, set 1: wrong movement; staff count by hand (+1 x5) -> review
    //    -> Watch Demonstration -> Repeat Set -> correct movement (verified)
    //  first exercise, set 2: a background person walks behind the patient
    //  second exercise, set 2: wrong movement again -> Continue Without Score
    const done = new Set();
    const order = [];
    let wrongFirst = false; // first-exercise review handled
    let setSince = { key: '', at: 0 };
    const wrongFor = (code) => (code === 'E1' ? 'E5' : 'E1');
    const plan = (code, text) => {
      const idx = order.indexOf(code);
      const set = setNumber(text);
      if (idx === 0 && set === 1 && !wrongFirst) return 'wrong';
      if (idx === 1 && set === 2) return 'wrong';
      return 'right';
    };
    const codeOf = (h1) => Object.entries(exercises).find(([, e]) => h1.toLowerCase().includes(e.name.toLowerCase()))?.[0] ?? null;
    const result = await driveSession(run, {
      exercises, id: 'A1',
      onScreen: async (h1, text) => {
        const code = codeOf(h1);
        if (code && !order.includes(code) && /repetitions this set/.test(text)) order.push(code);
        // Missing joints: on the first preparation screen, legs out of view.
        if (!done.has('joints') && /Can MIRA see you\?/.test(text)) {
          done.add('joints');
          run.log('Simulated patient stands too close: knees and ankles out of view');
          await pose({ cmd: 'hide_joints', id: 'A1', joints: [13, 14, 15, 16] });
          await run.wait(4000);
          const t = await run.text();
          await run.shot('missing-joints');
          run.check('Missing joints: dashboard does not say "Ready!"', !/Ready! We can see you/.test(t), t.match(/Can MIRA see you\?\n([^\n]*\n[^\n]*)/)?.[1]?.replace(/\n/g, ' / ') ?? '');
          await pose({ cmd: 'hide_joints', id: 'A1', joints: [] });
          await run.waitText(/Ready! We can see you/, 20000).then(() => run.check('Joints visible again: "Ready!"', true))
            .catch(() => run.check('Joints visible again: "Ready!"', false));
          await run.shot('joints-visible-again');
        }
        if (!code || !/repetitions this set/.test(text)) return;
        const set = setNumber(text);
        const key = `${code}-${set}-${wrongFirst}`;
        if (setSince.key !== key) setSince = { key, at: Date.now() };
        // Completion is refused while a set attempt is open.
        if (!done.has('attempts') && order[0] === code && set === 1) {
          done.add('attempts');
          await run.wait(1500);
          const session = (await sessionRecords(a.patientId)).session;
          const r = await fn(kiosk.token, 'kiosk-session', { action: 'complete_exercise', session_id: session.id, sequence_number: 1, sets_completed: 2, repetitions_completed: 10 });
          run.check('Exercise completion refused while the set attempt is open', !r.ok && ['attempts_not_final', 'invalid_progress'].includes(r.data?.code), r.data?.code);
        }
        // Wrong movement: the camera does not count it; after a while staff count by hand.
        if (plan(code, text) === 'wrong' && Date.now() - setSince.at > 9000 / run.speed && !done.has(`hand-${key}`)) {
          done.add(`hand-${key}`);
          await run.shot(`wrong-movement-not-counted-${code}`);
          run.check(`Wrong movement during ${exercises[code].name} is not counted by the camera`, /\b0 of 5\nrepetitions this set/.test(text));
          run.log('Staff count the repetitions by hand: +1 five times');
          const plus = run.page.getByRole('button', { name: /Add one repetition|^\+1$/ }).first();
          for (let i = 0; i < 5; i++) { await plus.click().catch(() => {}); await run.wait(400); }
        }
        // Second person in view during an INDIVIDUAL session (first exercise, set 2).
        // Documented single-person rule (docs/mira2/pose-service.md): counting
        // pauses while two people are seen and resumes when the patient is alone.
        if (!done.has('background') && order[0] === code && set === 2 && /\b[1-3] of 5\nrepetitions this set/.test(text)) {
          // Only once the camera is already counting this set, so a pause is a real pause.
          done.add('background');
          run.log('A second (simulated) person walks behind the patient, 4.5 m away (individual session)');
          await pose({ cmd: 'enter', id: 'BG', x: 1.1, z: 4.5, background: true, reveal_s: 0 });
          await pose({ cmd: 'exercise', id: 'BG', code: wrongFor(code), rep_s: 2.4 });
          const count = (t) => Number(t.match(/(\d+) of 5\nrepetitions this set/)?.[1] ?? -1);
          const before = count(text);
          await new Promise((r) => setTimeout(r, 7000)); // real time: several repetitions' worth
          const during = count(await run.text());
          await run.shot('individual-second-person-in-view');
          run.check('Individual session: counting pauses while a second person is in view (single-person rule)', during === before, `${before} -> ${during}`);
          await pose({ cmd: 'leave', id: 'BG' });
          let after = '';
          const resumed = await run.until(async () => { after = await run.text(); return count(after) > during || /Complete Set|Checking|Rest|Exercise completed/.test(after); }, { timeout: 45000, what: 'counting resumes' }).catch(() => false);
          run.check('Individual session: counting resumes when the patient is alone again', resumed, `${during} -> ${count(after)}`);
        }
      },
      perform: async (code, text) => {
        if (!order.includes(code)) order.push(code);
        return plan(code, text) === 'wrong' ? wrongFor(code) : code;
      },
      onReview: async (text, h1) => {
        await run.shot(`review-${h1}`);
        const code = codeOf(h1);
        const wrong = await run.has(/Repeat Set/);
        if (order[0] === code && !wrongFirst) {
          wrongFirst = true;
          run.check('Wrong exercise detected (synthetic recognizer): Repeat Set / Watch Demonstration / Continue Without Score offered',
            wrong && (await run.has(/Watch Demonstration/)) && (await run.has(/Continue Without Score/)));
          await run.click(/Watch Demonstration/);
          await run.wait(3000);
          await run.shot('watch-demonstration');
          run.check('Watch Demonstration opens the demonstration', /demonstration/i.test(await run.text()));
          await run.page.keyboard.press('Escape');
          await run.page.getByRole('dialog').getByRole('button', { name: /^Back/ }).click().catch(() => {});
          await run.wait(1500);
          await run.click(/Repeat Set/);
          run.log(`Repeat Set: the patient now performs ${exercises[code].name} correctly`);
          return true;
        }
        run.check(`Review on "${h1}": Continue Without Score offered`, await run.has(/Continue Without Score/));
        await run.click(/Continue Without Score/);
        return true;
      },
    });
    run.check('A. Session completed after recovery', result.completed);
  });
  await run.step('A. Attempts, scores and a late-arriving score', async () => {
    const r = await sessionRecords(a.patientId);
    const outcomes = r.attempts.map((x) => x.outcome);
    run.log(`Set attempts: ${outcomes.join(', ')}`);
    run.check('Wrong-exercise attempt recorded and replaced (Repeat Set)', r.attempts.filter((x) => x.set_number === 1).length >= 2);
    run.check('No attempt left in progress', !outcomes.includes('in_progress'));
    const unscored = r.attempts.find((x) => x.outcome !== 'verified' && x.outcome !== 'in_progress');
    const seq = r.exercises.find((e) => e.id === unscored?.session_exercise_id)?.sequence_number;
    if (unscored && seq) {
      const late = await fn(kiosk.token, 'kiosk-session', {
        action: 'record_bout_score', session_id: r.session.id, sequence_number: seq, set_number: unscored.set_number,
        bout_number: 1, scored: false, reason: 'too_short', set_attempt_id: unscored.id,
      });
      const stored = (await adminRest(`bout_scores?set_attempt_id=eq.${unscored.id}&select=status`)).data;
      run.check(`Late score for a finalized "${unscored.outcome}" attempt is never accepted`,
        late.ok && (late.data?.status === 'rejected' || late.data?.already === true) && stored.every((b) => b.status === 'rejected'),
        `reply ${JSON.stringify({ status: late.data?.status, already: late.data?.already, code: late.data?.code })}; stored ${stored.map((b) => b.status).join(',')}`);
      const seen = await rest(a.token, `bout_scores?set_attempt_id=eq.${unscored.id}&select=id`);
      run.check('Patient app never sees the rejected late score', seen.ok && seen.data.length === 0);
    } else run.issue('No unaccepted attempt found for the late-score check');
    const accepted = r.bouts.filter((b) => b.status === 'accepted');
    run.check('Accepted synthetic scores kept for verified sets', accepted.length > 0, `${accepted.length} accepted`);
  });

  // ------------------------------------------------------------------ B
  await run.step('B. Kinect disconnected: live rehabilitation is held back', async () => {
    await pose({ cmd: 'leave', id: 'A1' }).catch(() => {}); // Farah walks away
    await run.tryClick(/^Finish|^Return to Start|^Modes/);
    await run.waitText(/Choose how MIRA works today/, 30000);
    const b = await newIndividual(run, therapist, exercises, 'Ghada', runId, { codes: ['E1'], sets: 1, reps: 5, rest_seconds: 10 });
    const cameras = await poseGet('/v1/cameras');
    run.check('The Kinect v2 is the only live camera offered', cameras?.sources?.filter((c) => !c.testing).map((c) => c.id).join() === 'kinect_v2');
    run.check('The dashboard has no camera selector', (await run.page.getByRole('radio').count()) === 0);
    const enabled = (name) => run.page.getByRole('button', { name }).first().isEnabled();
    const unplug = async () => { run.log('The simulated Kinect is unplugged'); await pose({ cmd: 'kinect', connected: false }); await run.waitText(/Kinect not connected/, 20000); };
    const plugIn = async (name) => { run.log('The simulated Kinect is plugged in again'); await pose({ cmd: 'kinect', connected: true }); await run.until(() => enabled(name), { what: 'Kinect ready', timeout: 40000 }); };

    await unplug();
    await run.shot('kinect-disconnected-home');
    run.check('Home: "Kinect not connected" shown', /Kinect not connected/.test(await run.text()));
    run.check('Home: individual session cannot be opened', !(await enabled(/^Individual session/)));
    run.check('Home: group session cannot be opened', !(await enabled(/^Group session/)));
    await plugIn(/^Individual session/);
    run.check('Home: available again by itself after reconnecting', await enabled(/^Group session/));

    await toIndividualLink(run);
    await linkAndStart(run, b);
    await run.until(() => run.has(/^Start Session/), { what: 'session plan', timeout: 30000 });
    await unplug();
    await run.shot('kinect-disconnected-session');
    run.check('Session plan: the exercise cannot be started', !(await enabled(/^Start Session/)));
    run.check('No set attempt was recorded while disconnected', (await sessionRecords(b.patientId)).attempts.length === 0);
    await plugIn(/^Start Session/);
    await enterAndCalibrate(run, 'B1', 0);
    const result = await driveSession(run, { exercises, id: 'B1' });
    run.check('The session completes after reconnecting', result.completed);
    const r = await sessionRecords(b.patientId);
    run.check('All attempts are full Kinect attempts', r.attempts.length > 0 && r.attempts.every((x) => x.camera_source === 'kinect_v2' && x.assessment_mode === 'full'), r.attempts.map((x) => `${x.camera_source}/${x.assessment_mode}`).join(', '));
    await pose({ cmd: 'leave', id: 'B1' });
  });

  // ------------------------------------------------------------------ C
  await run.step('C. Session cancellation (End Session)', async () => {
    const c = await newIndividual(run, therapist, exercises, 'Hala', runId, { codes: ['E1', 'E5'], sets: 2, reps: 5, rest_seconds: 10 });
    await toIndividualLink(run);
    await linkAndStart(run, c);
    await enterAndCalibrate(run, 'C1', 0);
    await run.click(/^Start$/).catch(() => {});
    await run.click(/^Start Session/);
    await run.click(/^I.m Ready/, { timeout: 40000 });
    await run.waitText(/repetitions this set/, 30000);
    await pose({ cmd: 'exercise', id: 'C1', code: 'E1', rep_s: 2.4 });
    await run.wait(6000);
    await run.click(/^End Session/);
    await run.waitText(/End this session\?/, 10000);
    await run.shot('end-session-confirm');
    await run.page.getByRole('dialog').getByRole('button', { name: /^End Session/ }).click()
      .catch(() => run.button(/^End Session/).click());
    await pose({ cmd: 'stop', id: 'C1' });
    await run.until(async () => (await sessionRecords(c.patientId)).session?.status === 'cancelled', { what: 'session cancelled', timeout: 40000 });
    const r = await sessionRecords(c.patientId);
    run.check('Session saved as cancelled', r.session.status === 'cancelled');
    run.check('No attempt left in progress after cancelling', r.attempts.every((x) => x.outcome !== 'in_progress'), r.attempts.map((x) => x.outcome).join(', '));
    run.check('No provisional bout left after cancelling', r.bouts.every((x) => x.status !== 'provisional'));
    await run.wait(3000);
    await run.shot('after-cancel');
    await pose({ cmd: 'leave', id: 'C1' });
  });

  // ------------------------------------------------------------------ D
  await run.step('D. Group errors: unauthorized participant, duplicate scan, identity loss, reload, End Session', async () => {
    await run.tryClick(/^Return to Start|^Modes|^Finish/);
    await run.waitText(/Choose how MIRA works today/, 30000);
    const members = [];
    for (const label of ['Iman', 'Jude']) members.push(await createPatient(therapist.token, { label, runId }, (m) => run.log(m)));
    const outsider = await createPatient(therapist.token, { label: 'Karim', runId }, (m) => run.log(m));
    const group = await createGroup(run, therapist.token, members, exercises, { name: `SIM errors group ${runId}`, codes: ['E1', 'E5'], sets: 2 });
    run.qr.lobby = null;
    await run.click(/^Group session/);
    await run.until(() => run.qr.lobby, { what: 'lobby QR' });
    const bad = await fn(outsider.token, 'robot-lobby', { action: 'join', qr: run.qr.lobby, kind: 'group', group_session_id: group.id });
    run.check('Unauthorized patient cannot join the group', !bad.ok, bad.data?.code);
    for (const p of members) { const j = await joinLobby(run, p, group.id); p.slot = j?.slot; }
    const dup = await fn(members[1].token, 'robot-lobby', { action: 'join', qr: run.qr.lobby, kind: 'group', group_session_id: group.id });
    run.check('Duplicate scan does not add a second slot', dup.ok && dup.data?.already === true && dup.data?.linked_count === 2, `${dup.data?.linked_count} of ${dup.data?.expected_count}`);
    await run.shot('errors-lobby');
    const people = members.map((p, i) => ({ id: `D${i + 1}`, label: `Patient ${p.slot}`, x: [-0.55, 0.65][i], pace: [1, 1.5][i], patient: p }));
    // Iman's face was enrolled on an earlier visit: MIRA stores her SYNTHETIC face
    // code (the same face-enrollment "store" call the dashboard makes).
    const fc = await pose({ cmd: 'face_code', id: people[0].id });
    const stored = await fn(kiosk.token, 'face-enrollment', {
      action: 'store', patient_id: members[0].patientId, embedding: fc.embedding,
      quality: { samples: 5, faceSize: 140, score: 0.9 }, model_version: fc.modelVersion,
    });
    run.check(`${people[0].label}: face enrolment from an earlier visit stored (synthetic code)`, stored.ok, stored.data?.code ?? '');
    await standInRow(run, people);
    await run.click(/^Continue/);
    await identifyAll(run, people, { enrollFirst: false, faceEnrolled: [people[0].label] });

    const events = new Set();
    let reloadedAt = 0;
    const result = await driveGroup(run, {
      exercises, people,
      // The set during which Patient A's identity broke cannot be verified.
      expectReview: (p) => p === people[0] && events.has('lose') && !events.has('reviewed-after-loss') && events.add('reviewed-after-loss'),
      onSlot: async (p, phase, card) => {
        // Identity loss: Patient (first, face enrolled) leaves view briefly mid-set.
        if (p === people[0] && phase === 'exercising' && !events.has('lose')) {
          events.add('lose');
          await run.wait(3000);
          run.log(`${p.label} briefly leaves the camera's view (comes back with a new track)`);
          await pose({ cmd: 'lose', id: p.id, seconds: 4 });
          await run.wait(2500);
          await run.shot('identity-lost');
          const t = await card.innerText().catch(() => '');
          run.check('Identity loss shown on the card', /Identity check|cannot see|Not recognised|Checking/i.test(t), t.split('\n').find((l) => /Identity check|MIRA|recognised|Checking/.test(l)) ?? '');
          await run.until(async () => /MIRA is counting/.test(await card.innerText().catch(() => '')), { what: 'identity recovered', timeout: 40000 })
            .then(() => run.check('Identity recovered (simulated face code) and counting resumed', true))
            .catch(() => run.check('Identity recovered (simulated face code) and counting resumed', false));
          await run.shot('identity-recovered');
          return true;
        }
        // Background person during the GROUP session: identified slots keep counting.
        if (p === people[1] && phase === 'exercising' && events.has('lose') && !events.has('bg')) {
          events.add('bg');
          const count = async () => Number((await card.innerText().catch(() => '')).match(/(\d+)\s*\/\s*5/)?.[1] ?? -1);
          const before = await count();
          run.log('A non-participant (simulated) walks behind the group, 4.5 m away, waving');
          await pose({ cmd: 'enter', id: 'BG', x: 0.1, z: 4.5, background: true, reveal_s: 0 });
          await pose({ cmd: 'exercise', id: 'BG', code: 'E1', rep_s: 2.4 });
          await new Promise((r) => setTimeout(r, 9000)); // real time: several repetitions' worth
          const after = await count();
          await run.shot('group-background-person');
          run.check(`Group: background person excluded, ${p.label} keeps counting`, after > before || after === -1, `${before} -> ${after}`);
          const status = await poseGet('/v1/participants');
          run.check('Group: background person is never assigned to a slot', (status?.slots ?? []).every((s) => s.identity === 'identified' || s.identity === 'uncertain'));
          await pose({ cmd: 'leave', id: 'BG' });
          return true;
        }
        // Dashboard reload during the group session (second exercise).
        if (!events.has('reload') && events.has('bg') && phase === 'exercising' && /Squat/.test(await run.page.locator('h1').first().innerText().catch(() => ''))) {
          events.add('reload');
          run.log('Dashboard reloaded during the group session');
          reloadedAt = Date.now();
          await run.page.reload();
          await run.until(async () => /Resuming the group session/.test(await run.text()), { what: 'resume', timeout: 20000 })
            .then(() => run.shot('after-reload-resuming')).catch(() => {});
          await run.until(async () => /Let MIRA see everyone|Squat/.test(await run.text()), { what: 'resume', timeout: 40000 });
          await run.shot('after-reload');
          if (/Let MIRA see everyone/.test(await run.text())) {
            run.log('After the reload the dashboard checks everyone again (identification)');
            run.check('After reload: the camera service accepts the same session again (no "camera service is not available")',
              !(await run.until(async () => /camera service is not available/.test(await run.text()), { what: 'x', timeout: 6000 }).then(() => true).catch(() => false)));
            await identifyAll(run, people, { enrollFirst: false });
          }
          await run.until(async () => /Squat/.test(await run.text()) && (await run.page.locator('li.group-slot').count()) === 2, { what: 'group resumed', timeout: 60000 })
            .then(() => run.check('Group session resumed after reload', true))
            .catch(() => run.check('Group session resumed after reload', false));
          return true;
        }
        // End the session once Squat is under way after the reload.
        if (events.has('reload') && !events.has('end') && Date.now() - reloadedAt > 15000) {
          events.add('end');
          await run.click(/^End Session/);
          await run.waitText(/End the group session\?/, 10000);
          await run.shot('group-end-confirm');
          await run.page.getByRole('dialog').getByRole('button', { name: /^End Session/ }).click()
            .catch(() => run.button(/^End Session/).click());
          throw Object.assign(new Error('ended'), { ended: true });
        }
        return false;
      },
    }).catch((e) => { if (e.ended) return { ended: true }; throw e; });
    run.check('Group session ended by staff', result.ended === true);
    for (const p of people) await pose({ cmd: 'stop', id: p.id }).catch(() => {});
    for (const p of members) {
      await run.until(async () => ['cancelled', 'completed'].includes((await sessionRecords(p.patientId)).session?.status), { what: `${p.label} closed`, timeout: 40000 });
      const r = await sessionRecords(p.patientId);
      run.check(`${p.label}: session cancelled, nothing left open`, r.session.status === 'cancelled' && r.attempts.every((x) => x.outcome !== 'in_progress') && r.bouts.every((x) => x.status !== 'provisional'),
        `${r.session.status}; attempts ${r.attempts.map((x) => x.outcome).join(',')}`);
    }
    const outsiderSessions = (await adminRest(`rehab_sessions?patient_id=eq.${outsider.patientId}&select=id`)).data;
    run.check('Unauthorized patient has no session', outsiderSessions.length === 0);
    await run.wait(3000);
    await run.shot('group-after-end');
    for (const p of people) await pose({ cmd: 'leave', id: p.id }).catch(() => {});
  });
}
