// Run: node --test --experimental-strip-types src/network/network.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { adminAllowedDuring, adminItems } from '../admin/visibility.ts';
import { chooseAgent, DEFAULT_AGENT_URL, isLoopbackUrl } from './agentSelection.ts';
import { createHttpAgent, errorFromResponse, parseNetworks, parseStatus } from './httpAgent.ts';
import { INITIAL_KEYBOARD, MAX_INPUT, pressKey, typeableCharacters } from './keyboard.ts';
import { DEV_PREFIX, SimulatedAgent } from './simulatedAgent.ts';
import { AgentError, isValidPin, isValidSsid, needsPassword, signalBars, wifiPasswordProblem, type AgentErrorCode } from './types.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const source = (rel: string) => readFileSync(join(HERE, rel), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');

async function rejectsWith(promise: Promise<unknown>, code: AgentErrorCode) {
  await assert.rejects(promise, (e: unknown) => e instanceof AgentError && e.code === code, `expected ${code}`);
}

// ------------------------------------------------------------ validation

test('PIN, SSID and WPA password rules', () => {
  assert.ok(isValidPin('123456') && isValidPin('12345678'));
  assert.ok(!isValidPin('12345') && !isValidPin('123456789') && !isValidPin('12a456'));
  assert.ok(isValidSsid('Clinic') && !isValidSsid('') && !isValidSsid('x'.repeat(33)));
  assert.equal(wifiPasswordProblem('short'), 'At least 8 characters.');
  assert.equal(wifiPasswordProblem('long-enough'), null);
  assert.equal(wifiPasswordProblem('z'.repeat(64)), 'At most 63 characters.');
  assert.equal(wifiPasswordProblem('ab'.repeat(32).replace(/b/g, 'f')), null, '64 hex digits allowed');
  assert.notEqual(wifiPasswordProblem('pässwörd123'), null, 'non-ASCII rejected');
  assert.ok(needsPassword({ security: 'wpa2', saved: false }) && !needsPassword({ security: 'wpa2', saved: true }) && !needsPassword({ security: 'open', saved: false }));
  assert.deepEqual([0, 10, 30, 60, 90].map(signalBars), [0, 1, 2, 3, 4]);
});

// --------------------------------------------------------------- keyboard

test('keyboard can type every printable ASCII character', () => {
  const chars = typeableCharacters();
  for (let code = 0x20; code <= 0x7e; code++) assert.ok(chars.has(String.fromCharCode(code)), `missing ${JSON.stringify(String.fromCharCode(code))}`);
});

test('keyboard shift, caps, backspace, mode and length limit', () => {
  let { value, state } = pressKey('', INITIAL_KEYBOARD, { type: 'shift' });
  ({ value, state } = pressKey(value, state, { type: 'char', char: 'a' }));
  ({ value, state } = pressKey(value, state, { type: 'char', char: 'b' }));
  assert.equal(value, 'Ab', 'shift applies to one character');
  ({ state } = pressKey(value, state, { type: 'shift' }));
  ({ state } = pressKey(value, state, { type: 'shift' }));
  ({ value, state } = pressKey(value, state, { type: 'char', char: 'c' }));
  ({ value, state } = pressKey(value, state, { type: 'char', char: 'd' }));
  assert.equal(value, 'AbCD', 'caps lock stays on');
  ({ value, state } = pressKey(value, state, { type: 'backspace' }));
  assert.equal(value, 'AbC');
  ({ state } = pressKey(value, state, { type: 'mode', mode: 'symbols' }));
  assert.deepEqual(state, { mode: 'symbols', shift: 'off' });
  const full = pressKey('x'.repeat(MAX_INPUT), INITIAL_KEYBOARD, { type: 'char', char: 'y' });
  assert.equal(full.value.length, MAX_INPUT);
});

// ------------------------------------------------------- agent selection

test('production never uses the simulated agent', () => {
  assert.deepEqual(chooseAgent({ production: true, mock: 'true', devPin: '123456' }), { kind: 'http', baseUrl: DEFAULT_AGENT_URL });
  assert.equal(chooseAgent({ production: false, mock: 'true', devPin: ' 246810 ' }).kind, 'simulated');
  assert.deepEqual(chooseAgent({ production: false, mock: 'true', devPin: '' }), { kind: 'simulated', devPin: null });
  assert.equal(chooseAgent({ production: false }).kind, 'http', 'development defaults to the real agent');
});

test('agent address must be on this device', () => {
  assert.ok(isLoopbackUrl('http://127.0.0.1:8765') && isLoopbackUrl('http://localhost:9000/'));
  for (const bad of ['https://example.com', 'http://192.168.1.20:8765', 'http://127.0.0.1:8765/api', 'http://user:pw@127.0.0.1:8765', 'nonsense']) {
    assert.ok(!isLoopbackUrl(bad), bad);
    assert.deepEqual(chooseAgent({ production: true, agentUrl: bad }), { kind: 'http', baseUrl: DEFAULT_AGENT_URL }, bad);
  }
});

test('the simulation is imported only in development builds', () => {
  const agent = source('agent.ts');
  assert.match(agent, /if \(import\.meta\.env\.DEV && choice\.kind === 'simulated'\) \{\s*const \{ SimulatedAgent \} = await import\('\.\/simulatedAgent\.ts'\);/);
  assert.doesNotMatch(agent, /^import .*simulatedAgent/m, 'no static import of the simulation');
});

// ------------------------------------------------------------- HTTP agent

type Call = { url: string; init: RequestInit };
function fakeFetch(respond: (call: Call) => Response | Promise<Response>, calls: Call[] = []) {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(url), init: init ?? {} };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const session = { token: 'tok', expiresAt: Date.now() + 60_000 };

test('HTTP agent fails closed when the service is not running', async () => {
  const agent = createHttpAgent(DEFAULT_AGENT_URL, fakeFetch(() => Promise.reject(new TypeError('Failed to fetch'))));
  await rejectsWith(agent.health(), 'agent_unavailable');
  await rejectsWith(agent.unlock('123456'), 'agent_unavailable');
});

test('HTTP agent maps error responses and rejects malformed data', async () => {
  assert.equal(errorFromResponse(401, null).code, 'session_expired');
  assert.equal(errorFromResponse(409, null).code, 'busy');
  const lockout = errorFromResponse(403, { code: 'locked_out', retryAfterSeconds: 120 });
  assert.equal(lockout.code, 'locked_out');
  assert.equal(lockout.retryAfterSeconds, 120);
  assert.equal(errorFromResponse(500, { code: 'something_else' }).code, 'agent_unavailable');
  const agent = createHttpAgent(DEFAULT_AGENT_URL, fakeFetch(() => json(200, { unexpected: true })));
  await rejectsWith(agent.status(session), 'agent_unavailable');
  assert.throws(() => parseStatus({ radio: 'on' }));
  assert.deepEqual(parseNetworks({ networks: [{ ssid: 'A', security: 'wpa2', signal: 120 }, { bad: 1 }] }), [
    { ssid: 'A', signal: 100, security: 'wpa2', inUse: false, saved: false, simulated: false },
  ]);
});

test('HTTP agent sends secrets only in the request body, with the CSRF header', async () => {
  const calls: Call[] = [];
  const agent = createHttpAgent('http://127.0.0.1:8765/', fakeFetch(() => json(200, { attemptId: 'a1' }), calls));
  await agent.connect(session, 'Clinic', 'correct-horse-9');
  const call = calls[0]!;
  assert.equal(call.url, 'http://127.0.0.1:8765/v1/wifi/connect');
  assert.doesNotMatch(call.url, /correct-horse/);
  assert.deepEqual(JSON.parse(String(call.init.body)), { ssid: 'Clinic', password: 'correct-horse-9' });
  const headers = call.init.headers as Record<string, string>;
  assert.equal(headers['X-MIRA-Agent'], '1');
  assert.equal(headers.Authorization, 'Bearer tok');
  assert.equal(call.init.credentials, 'omit');
  assert.equal(call.init.cache, 'no-store');
});

// --------------------------------------------------------- simulated agent

function simulation(devPin: string | null = '246810') {
  let now = 1_000_000;
  const agent = new SimulatedAgent({ devPin, delay: async () => undefined, now: () => now });
  return { agent, advance: (ms: number) => (now += ms) };
}

test('simulated agent: development data only, clearly labelled', async () => {
  const { agent } = simulation();
  const s = await agent.unlock('246810');
  const status = await agent.status(s);
  assert.equal(status.simulated, true);
  assert.equal(status.state, 'connected');
  const list = await agent.networks(s);
  assert.ok(list.length >= 5);
  for (const n of list) {
    assert.equal(n.simulated, true);
    assert.ok(n.ssid.startsWith(DEV_PREFIX), n.ssid);
  }
});

test('simulated agent: PIN not configured, wrong PIN, lockout', async () => {
  await rejectsWith(simulation(null).agent.unlock('246810'), 'not_configured');
  const { agent, advance } = simulation();
  for (let i = 0; i < 4; i++) await rejectsWith(agent.unlock('111111'), 'wrong_pin');
  await rejectsWith(agent.unlock('111111'), 'locked_out');
  await rejectsWith(agent.unlock('246810'), 'locked_out');
  advance(31_000);
  assert.ok((await agent.unlock('246810')).token);
});

test('simulated agent: wrong password and timeout restore the previous network', async () => {
  const { agent, advance } = simulation();
  const s = await agent.unlock('246810');
  for (const ssid of [`${DEV_PREFIX}Wrong password demo`, `${DEV_PREFIX}Timeout demo`]) {
    const { attemptId } = await agent.connect(s, ssid, 'some-password');
    assert.deepEqual(await agent.attempt(s, attemptId), { state: 'connecting' });
    await rejectsWith(agent.connect(s, `${DEV_PREFIX}Therapy Room`, 'another-pass'), 'busy');
    advance(5000);
    const result = await agent.attempt(s, attemptId);
    assert.equal(result.state, 'failed');
    assert.equal(result.state === 'failed' && result.previousRestored, true);
    assert.equal((await agent.status(s)).ssid, `${DEV_PREFIX}MIRA Clinic`, 'previous network restored');
  }
});

test('simulated agent: connect, disconnect, reconnect, limited connectivity', async () => {
  const { agent, advance } = simulation();
  const s = await agent.unlock('246810');
  await rejectsWith(agent.connect(s, `${DEV_PREFIX}Therapy Room`, 'short'), 'invalid_request');
  let { attemptId } = await agent.connect(s, `${DEV_PREFIX}Therapy Room`, 'valid-password');
  advance(3000);
  assert.deepEqual(await agent.attempt(s, attemptId), { state: 'connected', connectivity: 'full' });
  assert.equal((await agent.status(s)).ssid, `${DEV_PREFIX}Therapy Room`);
  await agent.disconnect(s);
  assert.equal((await agent.status(s)).state, 'disconnected');
  ({ attemptId } = await agent.reconnect(s, `${DEV_PREFIX}MIRA Clinic`));
  advance(3000);
  assert.equal((await agent.attempt(s, attemptId)).state, 'connected');
  ({ attemptId } = await agent.connect(s, `${DEV_PREFIX}Guest (open)`, null));
  advance(3000);
  assert.deepEqual(await agent.attempt(s, attemptId), { state: 'connected', connectivity: 'limited' });
});

test('simulated agent: offline, scan limit and session expiry', async () => {
  const { agent, advance } = simulation();
  const s = await agent.unlock('246810');
  await agent.scan(s);
  await rejectsWith(agent.scan(s), 'rate_limited');
  agent.setOffline(true);
  await rejectsWith(agent.status(s), 'agent_unavailable');
  agent.setOffline(false);
  advance(11 * 60_000);
  await rejectsWith(agent.status(s), 'session_expired');
});

// ------------------------------------------------- admin gear and secrets

test('admin gear is hidden only during the countdown and the live exercise', () => {
  assert.deepEqual(
    (['overview', 'prepare', 'countdown', 'exercise', 'result', 'complete'] as const).map(adminAllowedDuring),
    [true, true, false, false, true, true],
  );
});

test('before sign-in the admin gear offers Wi-Fi Settings only', () => {
  for (const signedIn of [false, true]) {
    assert.deepEqual(adminItems('signed-out', signedIn, true), ['wifi']);
    assert.deepEqual(adminItems('config-error', signedIn, true), ['wifi']);
  }
  assert.deepEqual(adminItems('loading', false, true), [], 'no gear while the stored sign-in is still being read');
  for (const view of ['loading', 'not-kiosk', 'ready', 'connected', 'error'] as const) {
    assert.deepEqual(adminItems(view, true, true), ['wifi', 'signout'], view);
    assert.deepEqual(adminItems(view, false, true), [], `${view} without a signed-in kiosk`);
  }
  assert.deepEqual(adminItems('connected', true, false), [], 'still hidden during the countdown and live exercise');
});

test('the admin menu is driven by adminItems and keeps every item behind the PIN', () => {
  const app = source('../App.tsx');
  assert.match(app, /adminItems\(view\.kind, signedIn, adminAllowed, robotLinked\)/);
  assert.match(app, /items=\{adminMenuItems\}/);
  assert.match(app, /deviceName=\{signedIn \? deviceName : null\}/, 'no account details before sign-in');

  const menu = source('../components/AdminMenu.tsx');
  assert.match(menu, /canSignOut = items\.includes\('signout'\)/);
  assert.match(menu, /\{canSignOut \? \(\s*<button[^>]*onClick=\{\(\) => setView\('pin-signout'\)\}/, 'sign-out button only when allowed');
  assert.match(menu, /view === 'pin-signout' && canSignOut/, 'sign-out PIN prompt only when allowed');
  // Wi-Fi Settings opens only with a valid admin session from the PIN prompt.
  assert.equal(menu.match(/setView\('wifi'\)/g)?.length, 1, 'opened directly only after a successful unlock');
  assert.match(menu, /setView\(session && session\.expiresAt > Date\.now\(\) \? 'wifi' : 'pin-wifi'\)/);
  assert.match(menu, /onUnlocked=\{\(unlocked\) => \{\s*setSession\(unlocked\);\s*setView\('wifi'\);/);
  assert.match(menu, /view === 'wifi' && agent && session \?/);
  assert.match(menu, /onClose=\{close\}/, 'closing (and the idle timeout) still locks the admin session');
});

test('Unlink patient: only on the idle screen of a linked robot', () => {
  assert.deepEqual(adminItems('ready', true, true, true), ['wifi', 'unlink', 'signout']);
  assert.deepEqual(adminItems('ready', true, true, false), ['wifi', 'signout'], 'not when unlinked');
  assert.deepEqual(adminItems('connected', true, true, true), ['wifi', 'signout'], 'never during a session');
  assert.deepEqual(adminItems('error', true, true, true), ['wifi', 'signout']);
  assert.deepEqual(adminItems('signed-out', false, true, true), ['wifi'], 'never before sign-in');
  assert.deepEqual(adminItems('connected', true, false, true), [], 'gear hidden during the exercise');
});

test('Unlink patient: confirmation, then the admin PIN, then the server call', () => {
  const menu = source('../components/AdminMenu.tsx');
  assert.match(menu, /canUnlink = items\.includes\('unlink'\) && onUnlink !== undefined/);
  assert.match(menu, /\{canUnlink \? \(\s*<button[^>]*onClick=\{\(\) => setView\('confirm-unlink'\)\}/);
  assert.match(menu, /view === 'confirm-unlink' && canUnlink[\s\S]*?onConfirm=\{\(\) => setView\('pin-unlink'\)\}/);
  assert.match(menu, /view === 'pin-unlink' && canUnlink[\s\S]*?onUnlocked=\{\(unlocked\) => \{[\s\S]*?void runUnlink\(\);/);
  assert.equal(menu.match(/void runUnlink\(\)/g)?.length, 2, 'called only from the PIN prompt (and its development bypass)');
  assert.match(menu, /import\.meta\.env\.DEV\s*\?\s*\{ label: 'Unlink without PIN \(development build only\)'/);
  assert.match(source('../App.tsx'), /const result = await unlinkRobot\(\);/);
});

test('PINs and Wi-Fi passwords never reach browser storage or logs', () => {
  const files = [
    'types.ts', 'httpAgent.ts', 'simulatedAgent.ts', 'agent.ts', 'agentSelection.ts', 'keyboard.ts',
    '../components/AdminMenu.tsx', '../components/PinPrompt.tsx', '../components/WifiSettings.tsx',
    '../components/ConnectSheet.tsx', '../components/OnScreenKeyboard.tsx',
  ];
  for (const file of files) {
    const src = source(file);
    assert.doesNotMatch(src, /localStorage|sessionStorage|indexedDB|document\.cookie|console\./, file);
    assert.doesNotMatch(src, /supabase/i, `${file}: Wi-Fi and PINs stay separate from Supabase`);
  }
  assert.doesNotMatch(source('httpAgent.ts'), /\?(pin|password|ssid)=/, 'no secrets in query strings');
});

test('no hard-coded admin PIN in the kiosk', () => {
  for (const file of ['simulatedAgent.ts', 'agent.ts', '../components/PinPrompt.tsx', '../components/AdminMenu.tsx']) {
    assert.doesNotMatch(source(file), /['"`]\d{6,8}['"`]/, file);
  }
});
