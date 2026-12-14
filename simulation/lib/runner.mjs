// DEVELOPMENT SIMULATION runner core: one scenario run = one visible Chrome window
// on the simulation dashboard (http://127.0.0.1:5174), driven like a patient /
// staff member would, plus "virtual phones" (the app's own API calls) and the
// simulated pose service (http://127.0.0.1:8779). Pause / resume / speed / abort.
// Artifacts: testing/simulation/<run>/ (screenshots, video, results.json, log.txt).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DASHBOARD = 'http://127.0.0.1:5174';
export const POSE = 'http://127.0.0.1:8779';
export const ARTIFACTS = path.join(ROOT, 'testing', 'simulation');

export class Aborted extends Error {}

export async function pose(body) {
  const r = await fetch(`${POSE}/sim/command`, {
    method: 'POST', headers: { 'X-MIRA-Agent': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`pose ${body.cmd}: ${r.status}`);
  return r.json();
}
// As the dashboard does at the end of a group: no registered participants.
export async function clearParticipants() {
  await fetch(`${POSE}/v1/participants`, {
    method: 'POST', headers: { 'X-MIRA-Agent': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ participants: [] }),
  }).catch(() => {});
}
export async function poseGet(p) {
  const r = await fetch(`${POSE}${p}`, { headers: { 'X-MIRA-Agent': '1' } });
  return r.status === 204 ? null : r.json();
}

export class Run {
  constructor(scenario, { headless = false, onEvent = () => {} } = {}) {
    this.scenario = scenario;
    this.id = `${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}-${scenario}`;
    this.dir = path.join(ARTIFACTS, this.id);
    fs.mkdirSync(this.dir, { recursive: true });
    this.headless = headless;
    this.onEvent = onEvent;
    this.paused = false;
    this.aborted = false;
    this.speed = 1;
    this.steps = [];
    this.checks = [];
    this.issues = [];
    this.shotIndex = 0;
    this.lines = [];
    this.status = 'running';
  }

  // ------------------------------------------------------------ narration / results
  log(message) {
    const line = `${new Date().toLocaleTimeString()}  ${message}`;
    this.lines.push(line);
    fs.appendFileSync(path.join(this.dir, 'log.txt'), line + '\n');
    this.onEvent({ type: 'log', line });
  }
  check(name, ok, detail = '') {
    this.checks.push({ name, ok: Boolean(ok), detail });
    this.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
    return ok;
  }
  issue(text) {
    this.issues.push(text);
    this.log(`ISSUE  ${text}`);
  }
  async shot(name) {
    if (!this.page) return null;
    const file = `${String(++this.shotIndex).padStart(2, '0')}-${name.replace(/[^a-z0-9-]+/gi, '-').toLowerCase()}.png`;
    try {
      await this.page.screenshot({ path: path.join(this.dir, file) });
      this.onEvent({ type: 'shot', file });
    } catch { /* closing */ }
    return file;
  }
  async step(name, fn) {
    await this.gate();
    const started = Date.now();
    this.log(`STEP  ${name}`);
    this.onEvent({ type: 'step', name });
    try {
      const value = await fn();
      this.steps.push({ name, ok: true, seconds: Math.round((Date.now() - started) / 100) / 10 });
      return value;
    } catch (error) {
      if (error instanceof Aborted) throw error;
      this.steps.push({ name, ok: false, seconds: Math.round((Date.now() - started) / 100) / 10, error: String(error.message ?? error) });
      this.log(`ERROR in "${name}": ${error.message ?? error}`);
      await this.shot(`error-${name}`);
      await this.dumpScreen(`error in ${name}`);
      throw error;
    }
  }

  // ------------------------------------------------------------ control
  async setPaused(paused) {
    this.paused = paused;
    await pose({ cmd: paused ? 'pause' : 'resume' }).catch(() => {});
    this.log(paused ? 'Paused' : 'Resumed');
  }
  async setSpeed(speed) {
    this.speed = speed;
    await pose({ cmd: 'speed', value: speed }).catch(() => {});
    this.log(`Speed ×${speed}`);
  }
  abort() {
    this.aborted = true;
  }
  async gate() {
    while (this.paused && !this.aborted) await new Promise((r) => setTimeout(r, 200));
    if (this.aborted) throw new Aborted('aborted');
  }
  // Waits `ms` of scenario time (shorter at higher speed), honouring pause/abort.
  async wait(ms) {
    let left = ms;
    while (left > 0) {
      await this.gate();
      const slice = Math.min(200, left);
      await new Promise((r) => setTimeout(r, slice));
      left -= slice * this.speed;
    }
  }
  // Polls until fn() is truthy (real time; pause stops the clock).
  async until(fn, { timeout = 30000, every = 300, what = 'condition' } = {}) {
    let spent = 0;
    while (spent < timeout) {
      await this.gate();
      const value = await fn();
      if (value) return value;
      await new Promise((r) => setTimeout(r, every));
      if (!this.paused) spent += every;
    }
    throw new Error(`timed out waiting for ${what}`);
  }

  // ------------------------------------------------------------ browser
  async open() {
    this.browser = await chromium.launch({ channel: 'chrome', headless: this.headless,
      args: ['--window-size=1296,880', '--autoplay-policy=no-user-gesture-required'] });
    this.context = await this.browser.newContext({ viewport: { width: 1280, height: 800 },
      recordVideo: { dir: this.dir, size: { width: 1280, height: 800 } } });
    this.page = await this.context.newPage();
    this.consoleErrors = [];
    this.page.on('console', (m) => { if (m.type() === 'error') this.consoleErrors.push(m.text().slice(0, 300)); });
    this.page.on('pageerror', (e) => this.consoleErrors.push(`pageerror: ${String(e.message).slice(0, 300)}`));
    this.qr = { link: null, lobby: null };
    this.page.on('response', async (r) => {
      const url = r.url();
      if (r.request().method() !== 'POST' || !url.includes('/functions/v1/')) return;
      if (!url.includes('/robot-link') && !url.includes('/robot-lobby')) return;
      try {
        const body = await r.json();
        if (body && typeof body.qr === 'string') this.qr[url.includes('/robot-link') ? 'link' : 'lobby'] = body.qr;
      } catch { /* not JSON */ }
    });
    await this.page.goto(DASHBOARD);
  }
  async text() {
    try { return await this.page.locator('body').innerText({ timeout: 3000 }); } catch { return ''; }
  }
  async waitText(re, timeout = 30000) {
    return this.until(async () => re.test(await this.text()), { timeout, what: String(re) });
  }
  button(name) {
    return this.page.getByRole('button', { name }).filter({ visible: true }).first();
  }
  async has(name) {
    try { return (await this.page.getByRole('button', { name }).filter({ visible: true }).count()) > 0; } catch { return false; }
  }
  async enabled(name) {
    try {
      const b = this.button(name);
      return (await b.count()) > 0 && (await b.isEnabled());
    } catch { return false; }
  }
  async click(name, { timeout = 30000 } = {}) {
    await this.until(() => this.enabled(name), { timeout, what: `button ${name}` });
    await this.gate();
    await this.button(name).click();
  }
  // Clicks if the button is there and enabled; false when the screen moved on.
  async tryClick(name) {
    await this.gate();
    try {
      if (!(await this.enabled(name))) return false;
      await this.button(name).click({ timeout: 3000 });
      return true;
    } catch { return false; }
  }
  // Resets the simulated world but keeps the chosen speed.
  async resetWorld() {
    await clearParticipants();
    await pose({ cmd: 'camera', source: 'kinect_v2' }).catch(() => {}); // every run starts on the Kinect
    await pose({ cmd: 'reset' });
    await pose({ cmd: 'speed', value: this.speed });
  }

  // The admin PIN dialog: on a laptop without the Jetson network agent the
  // development build offers "Development: continue without PIN".
  async passPin() {
    if (await this.has(/without PIN/i)) {
      await this.button(/without PIN/i).click();
      return true;
    }
    return false;
  }
  // Staff: press and hold the gear, "Unlink patient", confirm, PIN (dev bypass).
  async staffUnlink() {
    const gear = this.page.getByRole('button', { name: /Kiosk administration/ });
    const box = await gear.boundingBox();
    await this.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await this.page.mouse.down();
    await new Promise((r) => setTimeout(r, 3500));
    await this.page.mouse.up();
    await this.click(/Unlink patient/, { timeout: 10000 });
    await this.page.getByRole('dialog').getByRole('button', { name: /^Continue$/ }).click({ timeout: 10000 });
    await this.until(() => this.passPin(), { what: 'PIN dialog', timeout: 10000 });
    await this.waitText(/Link MIRA to your phone|Scan to link|Choose how MIRA works today/i, 30000);
    await this.tryClick(/^Close$/);
  }
  async dumpScreen(why) {
    const text = (await this.text()).replace(/\s+\n/g, '\n').slice(0, 1500);
    let buttons = [];
    try { buttons = await this.page.getByRole('button').filter({ visible: true }).allInnerTexts(); } catch { /* */ }
    this.log(`SCREEN (${why}):\n${text}\nBUTTONS: ${buttons.map((b) => `[${b.replace(/\s+/g, ' ').trim()}]`).join(' ')}`);
  }
  async signInKiosk(email, password) {
    await this.until(async () => /Kiosk Sign-in|Welcome to MIRA|Choose how MIRA/.test(await this.text()), { what: 'dashboard' });
    if (/Kiosk Sign-in/.test(await this.text())) {
      const inputs = this.page.locator('input');
      await inputs.nth(0).fill(email);
      await inputs.nth(1).fill(password);
      await this.click(/^Sign in$/i);
    }
    await this.waitText(/Choose how MIRA works today/, 30000);
  }

  // ------------------------------------------------------------ finish
  async close(status) {
    this.status = status;
    try { await this.context?.close(); } catch { /* */ }
    try { await this.browser?.close(); } catch { /* */ }
    const videos = fs.readdirSync(this.dir).filter((f) => f.endsWith('.webm'));
    if (videos[0]) fs.renameSync(path.join(this.dir, videos[0]), path.join(this.dir, `${this.scenario}.webm`));
    const result = { scenario: this.scenario, run: this.id, status, steps: this.steps, checks: this.checks,
      issues: this.issues, consoleErrors: [...new Set(this.consoleErrors ?? [])].slice(0, 40),
      passed: this.checks.filter((c) => c.ok).length, failed: this.checks.filter((c) => !c.ok).length };
    fs.writeFileSync(path.join(this.dir, 'results.json'), JSON.stringify(result, null, 2));
    this.onEvent({ type: 'done', status, result });
    return result;
  }
}
