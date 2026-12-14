// DEVELOPMENT SIMULATION command-line runner.
//   node simulation/run.mjs <scenario> [--headless] [--speed N]
// scenarios: individual, group2, group3, navigation, errors, all

import { cleanupSimulation } from './lib/cleanup.mjs';
import { ensureStaff } from './lib/accounts.mjs';
import { Aborted, Run, clearParticipants, pose } from './lib/runner.mjs';

export const SCENARIOS = {
  individual: () => import('./scenarios/individual.mjs'),
  group2: () => import('./scenarios/group2.mjs'),
  group3: () => import('./scenarios/group3.mjs'),
  navigation: () => import('./scenarios/navigation.mjs'),
  errors: () => import('./scenarios/errors.mjs'),
};

export async function runScenario(name, { headless = false, speed = 1, onEvent, register } = {}) {
  const mod = await SCENARIOS[name]();
  const run = new Run(name, { headless, onEvent });
  register?.(run);
  await clearParticipants();
  await pose({ cmd: 'camera', source: 'kinect_v2' }).catch(() => {});
  await pose({ cmd: 'reset' }).catch(() => {});
  await run.setSpeed(speed);
  run.log(`DEVELOPMENT SIMULATION — ${mod.title}. Synthetic patients, synthetic recognition and synthetic scores.`);
  let status = 'passed';
  try {
    await ensureStaff();
    await cleanupSimulation((m) => run.log(m));
    await mod.run(run);
    if (run.checks.some((c) => !c.ok)) status = 'failed';
  } catch (error) {
    status = error instanceof Aborted ? 'aborted' : 'error';
    if (!(error instanceof Aborted)) run.log(`Scenario stopped: ${error.stack ?? error}`);
  }
  await clearParticipants();
  await pose({ cmd: 'reset' }).catch(() => {});
  const result = await run.close(status);
  run.log(`Finished: ${status} — ${result.passed} passed, ${result.failed} failed. Artifacts: ${run.dir}`);
  return result;
}

if (process.argv[1]?.endsWith('run.mjs')) {
  const args = process.argv.slice(2);
  const headless = args.includes('--headless');
  const speedAt = args.indexOf('--speed');
  const speed = speedAt >= 0 ? Number(args[speedAt + 1]) : 1;
  const names = args[0] === 'all' ? Object.keys(SCENARIOS) : [args[0]];
  if (!names[0] || !names.every((n) => SCENARIOS[n])) {
    console.error(`usage: node simulation/run.mjs <${Object.keys(SCENARIOS).join('|')}|all> [--headless] [--speed N]`);
    process.exit(2);
  }
  let failed = 0;
  for (const n of names) {
    const r = await runScenario(n, { headless, speed, onEvent: (e) => { if (e.type === 'log') console.log(e.line); } });
    if (r.status !== 'passed') failed++;
  }
  process.exit(failed ? 1 : 0);
}
