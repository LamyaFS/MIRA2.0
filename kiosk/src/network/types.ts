// Contract between the kiosk and the local MIRA network agent (Jetson).
//
// The kiosk never manages Wi-Fi itself: every operation goes through a
// NetworkAgent. Production uses the HTTP agent on the robot; development can
// use a clearly labelled simulation. The UI depends only on this interface,
// so the real agent can be connected without rewriting any screen.
//
// Secrets: passwords and PINs are passed straight through to the agent and
// never stored, logged or put in a URL by the kiosk.

export type Security = 'open' | 'wpa2' | 'wpa3' | 'enterprise';

export interface WifiNetwork {
  ssid: string;
  signal: number; // 0–100
  security: Security;
  inUse: boolean;
  saved: boolean; // a profile exists on the robot (reconnect without password)
  simulated: boolean; // true only for development data
}

export type Connectivity = 'full' | 'limited' | 'none' | 'unknown';

export interface WifiStatus {
  radio: 'on' | 'off';
  state: 'connected' | 'connecting' | 'disconnected' | 'unavailable';
  ssid: string | null;
  signal: number | null;
  security: Security | null;
  connectivity: Connectivity;
  simulated: boolean;
}

export type AttemptState =
  | { state: 'connecting' }
  | { state: 'connected'; connectivity: Connectivity }
  | { state: 'failed'; reason: FailureReason; previousRestored: boolean };

export type FailureReason = 'wrong_password' | 'timeout' | 'no_ip' | 'unsupported' | 'not_found' | 'unknown';

// Errors every agent call can report. 'agent_unavailable' is the safe
// default for anything unexpected (production fails closed).
export type AgentErrorCode =
  | 'agent_unavailable' // service not running / not reachable on this device
  | 'not_configured' // no admin PIN has been set up on the robot
  | 'wrong_pin'
  | 'locked_out' // too many wrong PINs; retry later
  | 'session_expired' // admin token expired: unlock again
  | 'busy' // another connection attempt is running
  | 'rate_limited' // e.g. scanning too often
  | 'invalid_request';

export class AgentError extends Error {
  readonly code: AgentErrorCode;
  readonly retryAfterSeconds: number | null;
  constructor(code: AgentErrorCode, retryAfterSeconds: number | null = null) {
    super(code);
    this.name = 'AgentError';
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface AdminSession {
  token: string; // short-lived; memory only
  expiresAt: number; // epoch ms
}

export interface NetworkAgent {
  readonly kind: 'http' | 'simulated';
  health(): Promise<{ ok: boolean; pinConfigured: boolean }>;
  unlock(pin: string): Promise<AdminSession>;
  lock(session: AdminSession): Promise<void>;
  status(session: AdminSession): Promise<WifiStatus>;
  scan(session: AdminSession): Promise<void>;
  networks(session: AdminSession): Promise<WifiNetwork[]>;
  connect(session: AdminSession, ssid: string, password: string | null): Promise<{ attemptId: string }>;
  attempt(session: AdminSession, attemptId: string): Promise<AttemptState>;
  disconnect(session: AdminSession): Promise<void>;
  reconnect(session: AdminSession, ssid: string): Promise<{ attemptId: string }>;
}

// ---------------------------------------------------------------- validation

export const PIN_MIN = 6;
export const PIN_MAX = 8;
export const WPA_MIN = 8;
export const WPA_MAX = 63;

export function isValidPin(pin: string): boolean {
  return new RegExp(`^\\d{${PIN_MIN},${PIN_MAX}}$`).test(pin);
}

// SSID: 1–32 bytes (UTF-8).
export function isValidSsid(ssid: string): boolean {
  const bytes = new TextEncoder().encode(ssid).length;
  return bytes >= 1 && bytes <= 32;
}

// WPA2/WPA3 personal: 8–63 printable ASCII characters, or exactly 64 hex digits.
export function wifiPasswordProblem(password: string): string | null {
  if (/^[0-9a-fA-F]{64}$/.test(password)) return null;
  if (!/^[\x20-\x7e]*$/.test(password)) return 'Use letters, numbers and symbols only.';
  if (password.length < WPA_MIN) return `At least ${WPA_MIN} characters.`;
  if (password.length > WPA_MAX) return `At most ${WPA_MAX} characters.`;
  return null;
}

export function needsPassword(network: Pick<WifiNetwork, 'security' | 'saved'>): boolean {
  return (network.security === 'wpa2' || network.security === 'wpa3') && !network.saved;
}

export const SECURITY_LABELS: Record<Security, string> = {
  open: 'Open network (not secured)',
  wpa2: 'Secured (WPA2)',
  wpa3: 'Secured (WPA3)',
  enterprise: 'Enterprise (not supported)',
};

// 0–4 bars for a 0–100 signal.
export function signalBars(signal: number | null): number {
  if (signal === null) return 0;
  if (signal >= 75) return 4;
  if (signal >= 50) return 3;
  if (signal >= 25) return 2;
  return signal > 0 ? 1 : 0;
}

export const FAILURE_MESSAGES: Record<FailureReason, string> = {
  wrong_password: 'The password was not accepted. Check it and try again.',
  timeout: 'The network did not respond in time.',
  no_ip: 'Connected to the network, but it did not provide an address.',
  unsupported: 'This type of network is not supported.',
  not_found: 'The network is no longer in range.',
  unknown: 'The connection could not be completed.',
};

export const AGENT_ERROR_MESSAGES: Record<AgentErrorCode, string> = {
  agent_unavailable: 'The network service is not available on this device.',
  not_configured: 'The admin PIN has not been set up on this robot.',
  wrong_pin: 'Incorrect PIN.',
  locked_out: 'Too many incorrect attempts. Try again later.',
  session_expired: 'Your admin session has ended. Enter the PIN again.',
  busy: 'Another connection is in progress. Please wait.',
  rate_limited: 'Please wait a moment before trying again.',
  invalid_request: 'That request was not accepted.',
};

export function agentErrorCode(error: unknown): AgentErrorCode {
  return error instanceof AgentError ? error.code : 'agent_unavailable';
}
