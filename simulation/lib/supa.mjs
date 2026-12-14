// DEVELOPMENT SIMULATION: the LOCAL Supabase stack only (refuses any other URL).
// The same HTTP calls the mobile app and the dashboard make (Auth, Edge
// Functions, RPCs), plus service-role helpers for the simulation's own staff
// accounts. Keys come from `npx supabase status` and are never printed.

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const MAILPIT = 'http://127.0.0.1:55324';
let cached = null;

export function local() {
  if (cached) return cached;
  const status = JSON.parse(execFileSync('npx supabase status -o json', { cwd: ROOT, encoding: 'utf8', shell: true,
    stdio: ['ignore', 'pipe', 'ignore'] }));
  const url = status.API_URL;
  const host = new URL(url).hostname;
  if (host !== '127.0.0.1' && host !== 'localhost') throw new Error(`refusing ${host}: local stack only`);
  cached = { url, anon: status.PUBLISHABLE_KEY ?? status.ANON_KEY, service: status.SERVICE_ROLE_KEY ?? status.SECRET_KEY };
  return cached;
}

async function call(pathname, { method = 'POST', token, key, body, headers = {} } = {}) {
  const { url, anon } = local();
  const r = await fetch(url + pathname, {
    method,
    headers: { apikey: key ?? anon, Authorization: `Bearer ${token ?? key ?? anon}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: r.status, ok: r.ok, data };
}

// ---------------------------------------------------------------- as a user
export async function signIn(email, password) {
  const r = await call('/auth/v1/token?grant_type=password', { body: { email, password } });
  if (!r.ok) throw new Error(`sign-in failed for ${email}: ${r.status} ${r.data?.error_code ?? ''}`);
  return { token: r.data.access_token, userId: r.data.user.id };
}
// 502/503 come from the local gateway while a function worker boots (the
// function never ran), so a short retry is safe.
export async function fn(token, name, body = {}) {
  for (let i = 0; ; i++) {
    const r = await call(`/functions/v1/${name}`, { token, body });
    if (![502, 503].includes(r.status) || i >= 4) return r;
    await new Promise((res) => setTimeout(res, 1500));
  }
}
export const rpc = (token, name, args = {}) => call(`/rest/v1/rpc/${name}`, { token, body: args });
export const rest = (token, query) => call(`/rest/v1/${query}`, { method: 'GET', token });

// ---------------------------------------------------------------- service role (local only)
const svc = () => local().service;
export const adminRest = (query, method = 'GET', body, prefer) =>
  call(`/rest/v1/${query}`, { method, key: svc(), body, headers: prefer ? { Prefer: prefer } : {} });
export const adminRpc = (name, args) => call(`/rest/v1/rpc/${name}`, { key: svc(), body: args });

export async function adminFindUser(email) {
  for (let page = 1; page < 50; page++) {
    const r = await call(`/auth/v1/admin/users?page=${page}&per_page=200`, { method: 'GET', key: svc() });
    const users = r.data?.users ?? [];
    const hit = users.find((u) => u.email === email);
    if (hit || users.length < 200) return hit ?? null;
  }
  return null;
}
export async function adminCreateUser(email, password) {
  const r = await call('/auth/v1/admin/users', { key: svc(), body: { email, password, email_confirm: true } });
  if (!r.ok) throw new Error(`create user ${email}: ${r.status}`);
  return r.data.id;
}

// ---------------------------------------------------------------- local mail (Mailpit)
// The verification email create-patient sends: open its link, as the patient would.
export async function verifyEmail(email, timeoutMs = 20000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const list = await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`)).json();
    const id = list.messages?.[0]?.ID;
    if (id) {
      const msg = await (await fetch(`${MAILPIT}/api/v1/message/${id}`)).json();
      const link = (msg.Text ?? '').match(/https?:\/\/\S+verify\S+/)?.[0] ?? (msg.HTML ?? '').match(/href="([^"]+verify[^"]+)"/)?.[1];
      if (link) {
        await fetch(link.replace(/&amp;/g, '&'), { redirect: 'manual' });
        return true;
      }
    }
    await new Promise((r) => setTimeout(r, 700));
  }
  throw new Error(`no verification email for ${email}`);
}
