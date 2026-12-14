// Group session helpers for the DEVELOPMENT SIMULATION: therapist creates the
// group (real group-session function), phones join the robot's lobby QR one at
// a time (real robot-lobby function), staff confirm each person on the real
// identification screen, then the simulated patients exercise at their own pace.

import { fn } from './supa.mjs';
import { pose, poseGet } from './runner.mjs';

// The service's "today" (settings: Asia/Dubai).
export function todayDubai() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

export async function createGroup(run, therapistToken, patients, exercises, { name, codes = ['E1', 'E5'], sets = 2, reps = 5, rest_seconds = 15 } = {}) {
  for (const p of patients) {
    const c = await fn(therapistToken, 'face-enrollment', { action: 'consent', patient_id: p.patientId });
    run.check(`Consent recorded for ${p.label}`, c.ok, c.data?.code ?? '');
  }
  const r = await fn(therapistToken, 'group-session', {
    action: 'create', name, patient_ids: patients.map((p) => p.patientId), scheduled_for: todayDubai(),
    exercises: codes.map((code) => ({ exercise_id: exercises[code].id, sets, repetitions: reps, rest_seconds })),
  });
  if (!r.ok) throw new Error(`group-session create: ${r.status} ${r.data?.code ?? ''}`);
  const group = { id: r.data.group_session_id, name };
  run.check(`Therapist created group "${name}"`, Boolean(group.id), `${codes.join(', ')} · ${sets}×${reps}`);
  return group;
}

// Patient phone: preview the lobby QR and join the group.
export async function joinLobby(run, patient, groupId) {
  const preview = await fn(patient.token, 'robot-lobby', { action: 'preview', qr: run.qr.lobby });
  const offered = preview.data?.groups?.some((g) => g.id === groupId);
  run.check(`${patient.label} app: lobby preview offers the group`, preview.ok && offered, preview.data?.code ?? '');
  const join = await fn(patient.token, 'robot-lobby', { action: 'join', qr: run.qr.lobby, kind: 'group', group_session_id: groupId });
  run.check(`${patient.label} app: joined the lobby`, join.ok, join.ok ? `slot ${join.data.slot}, ${join.data.linked_count} of ${join.data.expected_count}` : join.data?.code);
  return join.data;
}

// Identification: everyone stands in a row; staff confirm the person nearest
// the centre for each slot (that is how supervised assignment works).
// people: [{ id, slot, x }]
// faceEnrolled: labels of patients with a face enrolment from an earlier visit.
// They are recognised first, so a staff confirmation ("the unassigned person
// nearest the centre") is never ambiguous.
export async function identifyAll(run, people, { enrollFirst = true, faceEnrolled = [] } = {}) {
  await run.waitText(/Let MIRA see everyone/, 40000);
  await run.shot('identify-start');
  const order = [...people].sort((a, b) => Number(faceEnrolled.includes(b.label)) - Number(faceEnrolled.includes(a.label)) || Math.abs(a.x) - Math.abs(b.x));
  for (const person of order) {
    const card = run.page.locator('li.identify-slot').filter({ hasText: person.label });
    const confirm = card.getByRole('button', { name: /Staff: confirm this is/ });
    const byFace = async () => /(^|\n|\s)Identified/.test(await card.innerText().catch(() => ''));
    if (faceEnrolled.includes(person.label)) {
      await run.until(byFace, { what: `${person.label} recognised by the synthetic face code`, timeout: 20000 })
        .then(() => run.check(`${person.label}: recognised by the synthetic face code (earlier enrolment)`, true))
        .catch(() => run.check(`${person.label}: recognised by the synthetic face code (earlier enrolment)`, false));
    }
    await run.until(async () => (await byFace()) || ((await confirm.count()) > 0 && (await confirm.isEnabled())), { what: `confirm button for ${person.label}`, timeout: 30000 });
    await run.wait(1500);
    if (await byFace()) {
      run.log(`${person.label} already identified (simulated face code, or identity kept by MIRA) — no staff confirmation needed`);
      run.check(`${person.label}: identified without staff confirmation (synthetic face code or kept identity)`, true);
      await run.shot(`identified-${person.label}`);
      continue;
    }
    run.log(`Staff confirms ${person.label} (the simulated person standing nearest the centre)`);
    if (!(await confirm.click({ timeout: 5000 }).then(() => true).catch(() => false)) && (await byFace())) {
      run.log(`${person.label} was identified by the simulated face code first`);
      run.check(`${person.label}: identified without staff confirmation (synthetic face code or kept identity)`, true);
      continue;
    }
    await run.until(() => run.passPin(), { what: 'PIN dialog', timeout: 10000 });
    await run.until(async () => /(^|\n|\s)Identified/.test(await card.innerText()) || (await confirm.count()) === 0,
      { what: `${person.label} identified`, timeout: 20000 });
    await run.shot(`identified-${person.label}`);
    if (enrollFirst && person === order[0]) {
      const save = card.getByRole('button', { name: /Staff: save face for next time/ });
      if ((await save.count()) > 0) {
        run.log(`Staff saves ${person.label}'s face code (SIMULATED face code, not a real face)`);
        await save.click();
        await run.until(() => run.passPin(), { what: 'PIN dialog', timeout: 10000 });
        await run.until(async () => /Face saved/i.test(await card.innerText()), { what: 'face saved', timeout: 30000 });
        run.check(`${person.label}: face enrolment stored (synthetic code)`, true);
        await run.shot(`enrolled-${person.label}`);
      } else {
        run.issue(`"Staff: save face for next time" not offered for ${person.label}`);
      }
    }
  }
  await run.until(() => run.enabled(/^Start Exercises/), { what: 'Start Exercises enabled', timeout: 40000 });
  await run.shot('identify-all-ready');
  await run.wait(2000);
  await run.click(/^Start Exercises/);
}

const REP_S = { E1: 2.4, E2: 2.6, E3: 2.6, E4: 2.4, E5: 2.6 };

// Drives the group exercise screens. people: [{ id, label, pace }] (pace
// multiplies the repetition time: 1 = normal, 1.6 = slower).
export async function driveGroup(run, { exercises, people, onSlot, expectReview } = {}) {
  const byName = Object.entries(exercises).map(([code, e]) => [code, e.name.toLowerCase()]);
  const doing = new Map();
  const act = async (p, code) => {
    if (doing.get(p.id) === code) return;
    if (code === null) await pose({ cmd: 'stop', id: p.id });
    else await pose({ cmd: 'exercise', id: p.id, code, reps: null, rep_s: REP_S[code] ?? 2.5, pause_s: 0.9, pace: p.pace });
    doing.set(p.id, code);
  };
  const shotOnce = new Set();
  const once = async (key) => { if (!shotOnce.has(key)) { shotOnce.add(key); await run.shot(key); } };
  const restSince = new Map();
  // After Complete Set the card still says "exercising" for a moment: the same
  // set must not be restarted (its movement would leak into the next set).
  const doneSet = new Map();
  const setKey = async (card, h1) => `${h1}|${(await card.innerText().catch(() => '')).match(/Set \d+ of \d+/)?.[0] ?? ''}`;
  let since = Date.now();
  let lastH1 = '';

  for (let guard = 0; guard < 6000; guard++) {
    await run.gate();
    const text = await run.text();
    if (/Group Session Complete/.test(text)) {
      for (const p of people) await act(p, null);
      await once('group-complete');
      return { completed: true, text };
    }
    if (/Saving the session/.test(text)) { await run.wait(500); continue; }
    let h1 = '';
    try { h1 = (await run.page.locator('h1').first().innerText({ timeout: 1000 })).trim(); } catch { /* */ }
    if (h1 !== lastH1) {
      lastH1 = h1; since = Date.now(); await once(`exercise-${h1}`);
      if (process.env.SIM_LAYOUT_PROBE) {
        const info = await run.page.evaluate(() => {
          const box = (sel) => { const e = document.querySelector(sel); if (!e) return null; const r = e.getBoundingClientRect(); const cs = getComputedStyle(e);
            return `${sel} y=${Math.round(r.top)} h=${Math.round(r.height)} w=${Math.round(r.width)} display=${cs.display} rows=${cs.gridTemplateRows} cols=${cs.gridTemplateColumns} area=${cs.gridRow}/${cs.gridColumn} pos=${cs.position} overflow=${cs.overflowY}`; };
          return ['.group-exec', '.group-exec-demo', '.group-exec-media', '.group-exec .demo', '.group-exec .demo-frame', '.group-exec-steps', '.group-exec-slots', '.group-exec .action-bar'].map(box).join('\n');
        });
        run.log(`LAYOUT\n${info}`);
      }
    }
    if (Date.now() - since > 360000) throw new Error(`stuck on "${h1}" for 6 minutes`);
    const code = byName.find(([, name]) => h1.toLowerCase().includes(name))?.[0] ?? null;

    // The exercise on screen NOW (the screen may move on during this loop).
    const codeNow = async () => {
      let t = '';
      try { t = (await run.page.locator('h1').first().innerText({ timeout: 1000 })).trim().toLowerCase(); } catch { /* */ }
      return byName.find(([, name]) => t.includes(name))?.[0] ?? null;
    };
    for (const p of people) {
      const card = run.page.locator('li.group-slot').filter({ hasText: p.label });
      let cls = '';
      try { cls = (await card.getAttribute('class', { timeout: 1000 })) ?? ''; } catch { continue; }
      const phase = cls.match(/group-slot-(exercising|checking|review|resting|finished|skipped)/)?.[1];
      const finishedThisSet = phase === 'exercising' && doneSet.get(p.id) === (await setKey(card, h1));
      // The person is already moving when a hook runs (hooks may wait a while).
      if (phase === 'exercising' && code && !finishedThisSet && !(await card.getByRole('button', { name: /^Complete Set/ }).isEnabled().catch(() => false))) {
        const now = await codeNow();
        if (now) await act(p, now);
      }
      if (onSlot && (await onSlot(p, phase, card, code))) continue;
      if (phase === 'exercising') {
        restSince.delete(p.id);
        const complete = card.getByRole('button', { name: /^Complete Set/ });
        if (finishedThisSet) {
          await act(p, null);
        } else if ((await complete.count()) > 0 && (await complete.isEnabled())) {
          await act(p, null);
          doneSet.set(p.id, await setKey(card, h1));
          await once(`${p.label}-set-target-${h1}`);
          await complete.click().catch(() => {});
        } else if (code) { const now = await codeNow(); if (now) await act(p, now); }
      } else if (phase === 'resting') {
        await act(p, null);
        await once(`${p.label}-resting-${h1}`);
        if (!restSince.has(p.id)) restSince.set(p.id, Date.now());
        if (run.speed > 1 && Date.now() - restSince.get(p.id) > 6000 / run.speed) {
          await card.getByRole('button', { name: /Skip rest/ }).click().catch(() => {});
          restSince.delete(p.id);
        }
      } else if (phase === 'review') {
        await act(p, null);
        doneSet.delete(p.id); // a Retry would repeat the same set
        await once(`${p.label}-review-${h1}`);
        const text = await card.innerText().catch(() => '');
        if (expectReview?.(p, h1)) run.log(`Expected review for ${p.label} on "${h1}": ${text.split('\n').find((l) => /score|verif|check|interrupt|see/i.test(l)) ?? ''}`);
        else run.issue(`Unexpected verification review for ${p.label} on "${h1}"`);
        await card.getByRole('button', { name: /Continue Without Score/ }).click().catch(() => {});
      } else if (phase === 'finished' || phase === 'checking') {
        await act(p, null);
        if (phase === 'finished') await once(`${p.label}-finished-${h1}`);
      }
    }
    await run.wait(300);
    if (guard % 100 === 99) await run.dumpScreen(`group still on "${h1}"`);
  }
  throw new Error('group session did not finish');
}

export async function standInRow(run, people) {
  for (const p of people) {
    await pose({ cmd: 'enter', id: p.id, x: p.x, reveal_s: 4 });
    run.log(`Simulated ${p.label} (${p.id}) steps into view at x=${p.x} m`);
    await run.wait(1200);
  }
  if ((await poseGet('/sim/state')).mirrorCheck !== 'passed') {
    // The orientation check needs exactly one person in view.
    run.log('Orientation check needs one person: the others step aside briefly');
    for (const p of people.slice(1)) await pose({ cmd: 'leave', id: p.id });
    const { enterAndCalibrate } = await import('./individual.mjs');
    await pose({ cmd: 'leave', id: people[0].id });
    await enterAndCalibrate(run, people[0].id, people[0].x);
    for (const p of people.slice(1)) await pose({ cmd: 'enter', id: p.id, x: p.x, reveal_s: 3 });
  }
  await run.wait(4000);
}
