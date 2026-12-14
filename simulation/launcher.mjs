// DEVELOPMENT SIMULATION launcher: http://127.0.0.1:5180
//   node simulation/launcher.mjs
// Choose a scenario and press Start: a Chrome window opens on the simulation
// dashboard (http://127.0.0.1:5174) and the scenario plays in it. Pause /
// Resume / Speed / Stop & reset from this page. Artifacts (screenshots, video,
// results.json, log.txt) are listed per run from testing/simulation/.
// Local only: binds 127.0.0.1, refuses other Host headers, commands need a
// custom header (no cross-site form posts).

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import { cleanupSimulation } from './lib/cleanup.mjs';
import { ARTIFACTS, clearParticipants, pose } from './lib/runner.mjs';
import { runScenario, SCENARIOS } from './run.mjs';

const PORT = 5180;
const TITLES = {
  individual: 'Individual rehabilitation',
  group2: 'Two-patient group',
  group3: 'Three-patient group',
  navigation: 'Simulated navigation',
  errors: 'Error and recovery',
};

let current = null; // { name, run, promise }
let speed = 1;
const clients = new Set();
const history = [];

function broadcast(event) {
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of clients) res.write(data);
}
function note(line) {
  const event = { type: 'log', line: `${new Date().toLocaleTimeString()}  ${line}` };
  history.push(event);
  broadcast(event);
}

function state() {
  return { running: current?.name ?? null, paused: current?.run?.paused ?? false, speed,
    runs: listRuns() };
}
function listRuns() {
  if (!fs.existsSync(ARTIFACTS)) return [];
  return fs.readdirSync(ARTIFACTS).filter((d) => fs.statSync(path.join(ARTIFACTS, d)).isDirectory()).sort().reverse().slice(0, 30)
    .map((d) => {
      let result = null;
      try { result = JSON.parse(fs.readFileSync(path.join(ARTIFACTS, d, 'results.json'), 'utf8')); } catch { /* running or aborted */ }
      return { dir: d, status: result?.status ?? 'running', passed: result?.passed ?? null, failed: result?.failed ?? null,
        video: fs.existsSync(path.join(ARTIFACTS, d, `${result?.scenario ?? ''}.webm`)) ? `${result.scenario}.webm` : null };
    });
}

async function start(name) {
  if (current) throw new Error('a scenario is already running');
  if (!SCENARIOS[name]) throw new Error('unknown scenario');
  history.length = 0;
  current = { name };
  broadcast({ type: 'state', state: state() });
  current.promise = runScenario(name, {
    headless: false, speed,
    register: (run) => { current.run = run; },
    onEvent: (e) => { if (e.type === 'log') history.push(e); broadcast(e); },
  }).catch((e) => note(`Launcher: ${e.message}`)).finally(() => {
    current = null;
    broadcast({ type: 'state', state: state() });
  });
}

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>MIRA2 development simulation</title>
<style>
body{font:15px/1.45 system-ui,sans-serif;margin:0;background:#f4f7fb;color:#13233a}
header{background:#b45309;color:#fff;padding:.8rem 1.4rem}header h1{margin:0;font-size:1.25rem}header p{margin:.2rem 0 0;opacity:.95}
main{display:grid;grid-template-columns:22rem 1fr;gap:1.2rem;padding:1.2rem 1.4rem}
section{background:#fff;border-radius:12px;padding:1rem 1.1rem;box-shadow:0 1px 3px #0001}
h2{font-size:1rem;margin:0 0 .6rem}label{display:block;padding:.35rem .2rem;cursor:pointer}
button{font:inherit;padding:.45rem .9rem;margin:.2rem .2rem 0 0;border-radius:8px;border:1px solid #1d4ed8;background:#fff;color:#1d4ed8;cursor:pointer}
button.primary{background:#1d4ed8;color:#fff}button:disabled{opacity:.45;cursor:default}button.on{background:#dbeafe}
#log{height:26rem;overflow:auto;background:#0f172a;color:#e2e8f0;font:12.5px/1.4 ui-monospace,Consolas,monospace;padding:.6rem;border-radius:8px;white-space:pre-wrap}
.pass{color:#4ade80}.fail{color:#f87171}.step{color:#93c5fd;font-weight:600}.issue{color:#fbbf24}
table{border-collapse:collapse;width:100%;font-size:13px}td{padding:.25rem .4rem;border-top:1px solid #e5e7eb}
.small{font-size:13px;color:#475569}a{color:#1d4ed8}
</style></head><body>
<header><h1>MIRA2 — DEVELOPMENT SIMULATION</h1>
<p>Real dashboard, apps' functions and local database. Simulated people and camera; synthetic recognition and SYNTHETIC scores.
Not Kinect testing, not face-recognition or exercise-recognition accuracy, not clinical scoring validation.</p></header>
<main><div>
<section><h2>Scenario</h2><div id="scenarios"></div>
<p><button class="primary" id="start">Start</button><button id="pause">Pause</button><button id="resume">Resume</button></p>
<p>Speed: <span id="speeds"></span></p>
<p><button id="stop">Stop &amp; reset</button></p>
<p class="small" id="status"></p>
<p class="small">A Chrome window opens on the simulation dashboard (<a href="http://127.0.0.1:5174" target="_blank">127.0.0.1:5174</a>).
Voice and demonstrations play in that window. Speed shortens waits, rests and travel; repetitions never go faster than the real rep counters accept.</p>
</section>
<section style="margin-top:1rem"><h2>Runs (testing/simulation)</h2><table id="runs"></table></section>
</div>
<section><h2>Live log</h2><div id="log"></div></section></main>
<script>
const H={'X-MIRA-Sim':'1','Content-Type':'application/json'};
const titles=${JSON.stringify(TITLES)};
let chosen='individual',st={};
const $=(id)=>document.getElementById(id);
$('scenarios').innerHTML=Object.entries(titles).map(([k,t])=>'<label><input type="radio" name="sc" value="'+k+'"'+(k===chosen?' checked':'')+'> '+t+'</label>').join('');
document.querySelectorAll('input[name=sc]').forEach(r=>r.onchange=()=>chosen=r.value);
$('speeds').innerHTML=[0.5,1,2,4].map(s=>'<button data-s="'+s+'">×'+s+'</button>').join('');
document.querySelectorAll('[data-s]').forEach(b=>b.onclick=()=>post('/api/speed',{speed:Number(b.dataset.s)}));
async function post(u,b){const r=await fetch(u,{method:'POST',headers:H,body:JSON.stringify(b||{})});const j=await r.json();if(!r.ok)alert(j.error||'failed');else show(j)}
$('start').onclick=()=>post('/api/start',{scenario:chosen});
$('pause').onclick=()=>post('/api/pause');$('resume').onclick=()=>post('/api/resume');$('stop').onclick=()=>post('/api/stop');
function cls(l){return /PASS/.test(l)?'pass':/FAIL|ERROR|stopped/.test(l)?'fail':/STEP/.test(l)?'step':/ISSUE/.test(l)?'issue':''}
function add(l){const d=document.createElement('div');d.className=cls(l);d.textContent=l;$('log').appendChild(d);$('log').scrollTop=1e9}
function show(s){st=s;$('start').disabled=!!s.running;$('pause').disabled=!s.running||s.paused;$('resume').disabled=!s.running||!s.paused;
document.querySelectorAll('[data-s]').forEach(b=>b.classList.toggle('on',Number(b.dataset.s)===s.speed));
$('status').textContent=s.running?('Running: '+titles[s.running]+(s.paused?' (paused)':'')):'Idle';
$('runs').innerHTML=(s.runs||[]).map(r=>'<tr><td><a href="/artifacts/'+r.dir+'/" target="_blank">'+r.dir+'</a></td><td>'+r.status+(r.passed!==null?' · '+r.passed+'✓ '+r.failed+'✗':'')+'</td><td>'+(r.video?'<a href="/artifacts/'+r.dir+'/'+r.video+'" target="_blank">video</a>':'')+'</td></tr>').join('')}
const es=new EventSource('/api/events');es.onmessage=(m)=>{const e=JSON.parse(m.data);if(e.type==='log')add(e.line);if(e.type==='state')show(e.state);if(e.type==='done'||e.type==='step')fetch('/api/state').then(r=>r.json()).then(show)};
fetch('/api/state').then(r=>r.json()).then(show);
</script></body></html>`;

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}

const MIME = { '.png': 'image/png', '.webm': 'video/webm', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8' };

function artifact(res, rel) {
  const file = path.resolve(ARTIFACTS, decodeURIComponent(rel));
  if (!file.startsWith(path.resolve(ARTIFACTS) + path.sep) && file !== path.resolve(ARTIFACTS)) return send(res, 403, { error: 'forbidden' });
  if (!fs.existsSync(file)) return send(res, 404, { error: 'not found' });
  if (fs.statSync(file).isDirectory()) {
    const files = fs.readdirSync(file).sort();
    const list = files.map((f) => f.endsWith('.png') ? `<figure style="display:inline-block;margin:.4rem"><a href="${f}"><img src="${f}" width="320"></a><figcaption style="font-size:12px">${f}</figcaption></figure>` : `<p><a href="${f}">${f}</a></p>`).join('');
    return send(res, 200, `<!doctype html><meta charset="utf-8"><title>${path.basename(file)}</title><body style="font:14px system-ui;margin:1rem"><h2>${path.basename(file)}</h2>${list}</body>`, 'text/html; charset=utf-8');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const host = req.headers.host ?? '';
  if (host !== `127.0.0.1:${PORT}` && host !== `localhost:${PORT}`) return send(res, 403, { error: 'local only' });
  const url = new URL(req.url, `http://${host}`);
  try {
    if (req.method === 'GET' && url.pathname === '/') return send(res, 200, PAGE, 'text/html; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/api/state') return send(res, 200, state());
    if (req.method === 'GET' && url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      for (const e of history) res.write(`data: ${JSON.stringify(e)}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (req.method === 'GET' && url.pathname.startsWith('/artifacts/')) return artifact(res, url.pathname.slice('/artifacts/'.length));
    if (req.method !== 'POST' || req.headers['x-mira-sim'] !== '1') return send(res, 404, { error: 'not found' });
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 10_000) return send(res, 413, { error: 'too large' }); }
    const body = raw ? JSON.parse(raw) : {};
    if (url.pathname === '/api/start') { await start(String(body.scenario)); return send(res, 200, state()); }
    if (url.pathname === '/api/pause') { await current?.run?.setPaused(true); return send(res, 200, state()); }
    if (url.pathname === '/api/resume') { await current?.run?.setPaused(false); return send(res, 200, state()); }
    if (url.pathname === '/api/speed') {
      const s = Number(body.speed);
      if (![0.5, 1, 2, 4].includes(s)) return send(res, 400, { error: 'speed must be 0.5, 1, 2 or 4' });
      speed = s;
      if (current?.run) await current.run.setSpeed(s); else await pose({ cmd: 'speed', value: s }).catch(() => {});
      return send(res, 200, state());
    }
    if (url.pathname === '/api/stop') {
      if (current?.run) { current.run.abort(); await current.promise; }
      note('Reset: closing anything left open on the SIMULATION robot…');
      await clearParticipants();
      await pose({ cmd: 'reset' }).catch(() => {});
      await cleanupSimulation(note).catch((e) => note(`Reset failed: ${e.message}`));
      note('Reset done. Previous simulated records stay (immutable) but are closed; the next run uses new synthetic patients.');
      return send(res, 200, state());
    }
    return send(res, 404, { error: 'not found' });
  } catch (error) {
    return send(res, 409, { error: String(error.message ?? error) });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`MIRA2 DEVELOPMENT SIMULATION launcher: http://127.0.0.1:${PORT}`);
});
