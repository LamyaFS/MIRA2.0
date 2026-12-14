// Drives one individual session on the dashboard, reacting to whatever screen is
// shown, while the simulated patient (pose service) performs the exercise named
// on screen. Used by the individual and navigation scenarios.

import { pose, poseGet } from './runner.mjs';

const REP_S = { E1: 2.4, E2: 2.6, E3: 2.6, E4: 2.4, E5: 2.6 };

export async function enterAndCalibrate(run, id = 'P1', x = 0) {
  await pose({ cmd: 'enter', id, x, reveal_s: 5 });
  run.log(`Simulated patient ${id} steps in front of MIRA (joints appear over ~5 s)`);
  const st = await poseGet('/sim/state');
  if (st.mirrorCheck === 'passed') return;
  // The orientation check runs on depth cameras only (no recognition on the laptop camera).
  if (st.camera === 'webcam') { run.log('Laptop camera: no orientation check (depth cameras only)'); return; }
  await run.wait(5500);
  for (let attempt = 0; attempt < 3; attempt++) {
    run.log('Orientation check: the simulated patient raises the RIGHT arm (once per service start)');
    // The check needs >= 1 s of real time with the arm up, whatever the speed.
    await pose({ cmd: 'mirror', id, seconds: 3 * run.speed });
    try {
      await run.until(async () => (await poseGet('/sim/state')).mirrorCheck === 'passed', { what: 'mirror check', timeout: 8000 });
      return;
    } catch { await run.wait(1000); }
  }
  throw new Error('orientation (mirror) check did not pass');
}

async function heading(run) {
  try { return (await run.page.locator('h1').first().innerText({ timeout: 1000 })).trim(); } catch { return ''; }
}

// exercises: { E1: {name}, ... } from the database.
// Hooks (all optional, for the error scenarios):
//   perform(code, text) -> the code the simulated patient actually performs
//   onReview(text, h1)  -> handles the verification review; true when handled
//   onScreen(h1, text)  -> called every loop; may act on the screen
export async function driveSession(run, { exercises, id = 'P1', fast = false, perform, onReview, onScreen } = {}) {
  const byName = Object.entries(exercises).map(([code, e]) => [code, e.name.toLowerCase()]);
  const seen = new Set();
  let performing = null;
  let restSince = null;
  let lastScreen = '';
  let sinceScreen = null;
  const doing = async (code) => {
    if (code === false) return; // hook keeps the current movement
    if (performing === code) return;
    if (code === null) await pose({ cmd: 'stop', id });
    else await pose({ cmd: 'exercise', id, code, reps: null, rep_s: REP_S[code] ?? 2.5, pause_s: 0.9 });
    performing = code;
  };

  for (let guard = 0; guard < 4000; guard++) {
    await run.gate();
    const text = await run.text();
    const h1 = await heading(run);
    const screen = `${h1}`;
    if (screen !== lastScreen) {
      lastScreen = screen;
      sinceScreen = Date.now();
      if (!seen.has(h1)) {
        seen.add(h1);
        await run.shot(`screen-${h1 || 'untitled'}`);
      }
    }

    if (/Session Complete/i.test(text) && (await run.has(/^Finish/))) {
      await doing(null);
      await run.shot('session-complete');
      await run.wait(4000);
      return { completed: true };
    }
    if (await run.enabled(/^Start Session/)) {
      await run.shot('session-plan');
      await run.wait(2500);
      await run.tryClick(/^Start Session/);
      continue;
    }
    if (await run.has(/Cancel Countdown/)) {
      await doing(null);
      await run.wait(500);
      continue;
    }
    // Verification review (should not happen in the happy path).
    if (await run.has(/Continue Without Score/)) {
      await doing(null);
      if (onReview && (await onReview(text, h1))) continue;
      run.issue(`Unexpected verification review on "${h1}"`);
      await run.tryClick(/Continue Without Score/);
      continue;
    }
    if (/Checking your exercise/i.test(text)) {
      await doing(null);
      await run.wait(500);
      continue;
    }
    if (await run.has(/Skip rest/)) {
      await doing(null);
      if (restSince === null) {
        restSince = Date.now();
        await run.shot('rest-countdown');
      }
      if ((fast || run.speed > 1) && Date.now() - restSince > 6000 / run.speed) {
        await run.tryClick(/Skip rest/);
        restSince = null;
      }
      await run.wait(400);
      continue;
    }
    restSince = null;
    if (onScreen) await onScreen(h1, text);
    const code = byName.find(([, name]) => h1.toLowerCase().includes(name))?.[0] ?? null;
    const exercising = await run.has(/Skip Exercise/) && (await run.has(/End Session/)) && /set\s*\d|repetition|reps?/i.test(text);
    if (await run.enabled(/Complete Set/)) {
      await doing(null);
      await run.wait(800);
      await run.tryClick(/Complete Set/);
      continue;
    }
    // Mid-session the dashboard should never fall back to the plan; if it does,
    // record it and continue with the dashboard's own "Continue Session".
    if (/Ready for Your Session\?/.test(h1) && (await run.enabled(/^Continue Session/))) {
      run.issue('Dashboard returned to the session plan ("Continue Session") in the middle of the session');
      await run.dumpScreen('plan screen mid-session');
      await run.tryClick(/^Continue Session/);
      await run.wait(1500);
      continue;
    }
    // Preparation: the primary action that starts the exercise.
    for (const name of [/^I.m Ready/, /^Resume Exercise/, /^Start$/]) {
      if (await run.enabled(name)) {
        await run.wait(2500); // time to see the demonstration and hear the voice

        await run.tryClick(name);
        break;
      }
    }
    if (exercising && code) {
      await doing(perform ? await perform(code, text) : code);
    }
    for (const name of [/^Complete Exercise/, /^Next Exercise/, /^Continue$/, /^Finish Session/]) {
      if (await run.enabled(name)) {
        await doing(null);
        await run.shot(`result-${h1}`);
        await run.wait(3000);
        await run.tryClick(name);
        break;
      }
    }
    await run.wait(300);
    if (guard % 60 === 59) await run.dumpScreen(`still on "${h1}"`);
    if (screen === lastScreen && Date.now() - (sinceScreen ?? Date.now()) > 240000) throw new Error(`stuck on "${h1}" for 4 minutes`);
  }
  throw new Error('session did not finish');
}
