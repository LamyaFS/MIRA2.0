// "Reset" for the DEVELOPMENT SIMULATION. Simulated records are never deleted
// (scores and attempts are immutable by design); instead every run uses new
// synthetic patients, and this closes whatever a previous (aborted) run left open
// on the SIMULATION robot, through the apps' own functions:
//   robot: end the active session, close the lobby, unlink, finish navigation
//   therapist: cancel unfinished SIM group sessions
// Only the simulation robot (MIRA2-SIM-01) and SIMULATION therapist are touched.

import { KIOSK, SIM_PASSWORD, THERAPIST } from './accounts.mjs';
import { adminRest, fn, signIn } from './supa.mjs';

export async function cleanupSimulation(log = () => {}) {
  const kiosk = await signIn(KIOSK.email, SIM_PASSWORD);
  const device = (await adminRest(`devices?device_code=eq.${KIOSK.deviceCode}&select=id`)).data[0];
  if (!device) return;

  const open = (await adminRest(`rehab_sessions?device_id=eq.${device.id}&status=eq.active&select=id`)).data;
  for (const s of open) {
    const r = await fn(kiosk.token, 'kiosk-session', { action: 'end_session', session_id: s.id });
    log(`Reset: ended an unfinished simulated session (${r.ok ? 'ok' : r.data?.code ?? r.status})`);
  }
  const lobby = await fn(kiosk.token, 'robot-lobby', { action: 'state' });
  if (lobby.ok && lobby.data?.lobby) {
    await fn(kiosk.token, 'robot-lobby', { action: 'close' });
    log('Reset: closed the open lobby');
  }
  const pending = await fn(kiosk.token, 'navigation-request', { action: 'pending' });
  for (const n of pending.data?.requests ?? (pending.data?.request ? [pending.data.request] : [])) {
    await fn(kiosk.token, 'navigation-request', { action: 'complete', id: n.id });
    log('Reset: finished a pending simulated navigation call');
  }
  await fn(kiosk.token, 'robot-link', { action: 'unlink' });

  const therapist = await signIn(THERAPIST.email, SIM_PASSWORD);
  const groups = await fn(therapist.token, 'group-session', { action: 'list' });
  for (const g of groups.data?.group_sessions ?? []) {
    if (['scheduled', 'lobby', 'in_progress'].includes(g.status)) {
      const r = await fn(therapist.token, 'group-session', { action: 'cancel', id: g.id });
      log(`Reset: cancelled SIM group "${g.name}" (${r.ok ? 'ok' : r.data?.code ?? r.status})`);
    }
  }
}
