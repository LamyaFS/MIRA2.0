// Activity monitor configuration (pure; read from the Vite environment in
// env.ts). The feature is OFF unless VITE_MIRA_MONITOR_ENABLED is exactly
// "true". All thresholds are uncalibrated placeholders (docs/activity-monitor.md).

import { isLoopbackUrl } from '../network/agentSelection.ts';

export const DEFAULT_FEED_URL = 'http://127.0.0.1:8766';

export interface MonitorConfig {
  enabled: boolean;
  simulated: boolean; // development builds only
  repCounting: boolean; // camera repetition counting (VITE_MIRA_REP_COUNTING_ENABLED)
  spokenCount: boolean; // say "one, two, three..." for camera-counted repetitions
  bouts: boolean; // exercise check + AI score per bout of 5 repetitions (VITE_MIRA_BOUTS_ENABLED)
  debug: boolean; // TESTING ONLY: on-screen overlay with the live predictions (any build)
  feedUrl: string;
  minConfidence: number;
  mismatchMs: number;
  minMismatchWindows: number;
  cooldownMs: number;
  noticeMs: number;
  minJointFraction: number;
  minMotion: number; // below this, a window is "uncertain" (standing / resting)
  staleMs: number;
}

export interface MonitorEnv {
  production: boolean;
  enabled?: string;
  simulated?: string;
  repCounting?: string;
  spokenCount?: string;
  bouts?: string;
  debug?: string;
  url?: string;
  minConfidence?: string;
  mismatchSeconds?: string;
  minMismatchWindows?: string;
  cooldownSeconds?: string;
  noticeSeconds?: string;
  minJointFraction?: string;
  minMotion?: string;
  staleSeconds?: string;
}

// A number from the environment, or the default when missing or out of range.
function num(value: string | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

export function readMonitorConfig(env: MonitorEnv): MonitorConfig {
  return {
    enabled: env.enabled === 'true',
    simulated: !env.production && env.simulated === 'true',
    // Independent of `enabled` (the wrong-exercise reminder): both read the same local feed.
    repCounting: env.repCounting === 'true',
    spokenCount: env.repCounting === 'true' && env.spokenCount === 'true',
    bouts: env.bouts === 'true',
    debug: env.debug === 'true',
    feedUrl: env.url && isLoopbackUrl(env.url) ? env.url.replace(/\/+$/, '') : DEFAULT_FEED_URL,
    // 0.95: from the KIMORE window evaluation (fewest false reminders).
    minConfidence: num(env.minConfidence, 0.95, 0.2, 1),
    mismatchMs: num(env.mismatchSeconds, 5, 1, 60) * 1000,
    minMismatchWindows: Math.round(num(env.minMismatchWindows, 3, 1, 20)),
    cooldownMs: num(env.cooldownSeconds, 20, 5, 600) * 1000,
    noticeMs: num(env.noticeSeconds, 10, 3, 60) * 1000,
    minJointFraction: num(env.minJointFraction, 0.8, 0.1, 1),
    // 0.15 torso lengths/s: just below real exercise (KIMORE 4 s windows: 1st
    // percentile 0.17). To be calibrated from a recording of standing/resting.
    minMotion: num(env.minMotion, 0.15, 0, 2),
    staleMs: num(env.staleSeconds, 3, 1, 30) * 1000,
  };
}
