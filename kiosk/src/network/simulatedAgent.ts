// DEVELOPMENT ONLY: a simulated network agent for building and testing the
// Wi-Fi screens on a laptop. Every network it reports is fake, named with a
// "DEV · " prefix and flagged `simulated: true`; it never touches a real
// network. It is loaded only by development builds with VITE_MIRA_NETWORK_MOCK
// set (see agent.ts) and is not included in production builds.
//
// Scenarios: scanning, successful connection, wrong password (previous network
// restored), timeout (previous network restored), limited connectivity
// (captive portal), unsupported enterprise network, disconnect / reconnect,
// PIN lockout and "agent offline".

import {
  AgentError,
  isValidPin,
  isValidSsid,
  wifiPasswordProblem,
  type AdminSession,
  type AttemptState,
  type Connectivity,
  type NetworkAgent,
  type Security,
  type WifiNetwork,
  type WifiStatus,
} from './types.ts';

export const DEV_PREFIX = 'DEV · ';

interface SimNetwork {
  ssid: string;
  signal: number;
  security: Security;
  saved: boolean;
  outcome: 'ok' | 'limited' | 'wrong_password' | 'timeout' | 'unsupported';
}

const NETWORKS: SimNetwork[] = [
  { ssid: `${DEV_PREFIX}MIRA Clinic`, signal: 82, security: 'wpa2', saved: true, outcome: 'ok' },
  { ssid: `${DEV_PREFIX}Therapy Room`, signal: 64, security: 'wpa3', saved: false, outcome: 'ok' },
  { ssid: `${DEV_PREFIX}Guest (open)`, signal: 47, security: 'open', saved: false, outcome: 'limited' },
  { ssid: `${DEV_PREFIX}Wrong password demo`, signal: 71, security: 'wpa2', saved: false, outcome: 'wrong_password' },
  { ssid: `${DEV_PREFIX}Timeout demo`, signal: 22, security: 'wpa2', saved: false, outcome: 'timeout' },
  { ssid: `${DEV_PREFIX}Hospital 802.1X`, signal: 58, security: 'enterprise', saved: false, outcome: 'unsupported' },
];

export interface SimulatedAgentOptions {
  devPin: string | null; // from VITE_MIRA_DEV_ADMIN_PIN; null = PIN not configured
  delay?: (ms: number) => Promise<void>;
  now?: () => number;
}

export class SimulatedAgent implements NetworkAgent {
  readonly kind = 'simulated' as const;
  private readonly devPin: string | null;
  private readonly delay: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private offline = false;
  private networksList: SimNetwork[] = NETWORKS.map((n) => ({ ...n }));
  private current: string | null = `${DEV_PREFIX}MIRA Clinic`;
  private connectivity: Connectivity = 'full';
  private connecting = false;
  private failedPins = 0;
  private lockedUntil = 0;
  private lastScan = -Infinity;
  private tokens = new Map<string, number>();
  private attempts = new Map<string, { readyAt: number; result: AttemptState; apply: () => void; applied: boolean }>();
  private counter = 0;

  constructor(options: SimulatedAgentOptions) {
    this.devPin = options.devPin && isValidPin(options.devPin) ? options.devPin : null;
    this.delay = options.delay ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? (() => Date.now());
  }

  // Development control: make every call fail as if the agent were not running.
  setOffline(offline: boolean): void {
    this.offline = offline;
  }

  isOffline(): boolean {
    return this.offline;
  }

  private async step(ms: number): Promise<void> {
    await this.delay(ms);
    if (this.offline) throw new AgentError('agent_unavailable');
  }

  private check(session: AdminSession): void {
    const expires = this.tokens.get(session.token);
    if (expires === undefined || expires < this.now()) throw new AgentError('session_expired');
  }

  async health() {
    await this.step(150);
    return { ok: true, pinConfigured: this.devPin !== null };
  }

  async unlock(pin: string): Promise<AdminSession> {
    await this.step(400);
    if (this.devPin === null) throw new AgentError('not_configured');
    if (this.now() < this.lockedUntil) throw new AgentError('locked_out', Math.ceil((this.lockedUntil - this.now()) / 1000));
    if (pin !== this.devPin) {
      this.failedPins += 1;
      if (this.failedPins >= 5) {
        this.failedPins = 0;
        this.lockedUntil = this.now() + 30_000;
        throw new AgentError('locked_out', 30);
      }
      throw new AgentError('wrong_pin');
    }
    this.failedPins = 0;
    const token = `sim-${++this.counter}-${Math.random().toString(36).slice(2)}`;
    const expiresAt = this.now() + 10 * 60_000;
    this.tokens.set(token, expiresAt);
    return { token, expiresAt };
  }

  async lock(session: AdminSession) {
    this.tokens.delete(session.token);
  }

  async status(session: AdminSession): Promise<WifiStatus> {
    await this.step(200);
    this.check(session);
    this.settle();
    const network = this.networksList.find((n) => n.ssid === this.current) ?? null;
    return {
      radio: 'on',
      state: this.connecting ? 'connecting' : network ? 'connected' : 'disconnected',
      ssid: network?.ssid ?? null,
      signal: network?.signal ?? null,
      security: network?.security ?? null,
      connectivity: network ? this.connectivity : 'none',
      simulated: true,
    };
  }

  async scan(session: AdminSession) {
    await this.step(100);
    this.check(session);
    if (this.now() - this.lastScan < 3000) throw new AgentError('rate_limited', 3);
    this.lastScan = this.now();
    await this.step(1500); // the active connection is never touched while scanning
    this.networksList = this.networksList.map((n) => ({ ...n, signal: Math.max(5, Math.min(99, n.signal + Math.round(Math.random() * 10 - 5))) }));
  }

  async networks(session: AdminSession): Promise<WifiNetwork[]> {
    await this.step(150);
    this.check(session);
    this.settle();
    return [...this.networksList]
      .sort((a, b) => b.signal - a.signal)
      .map((n) => ({ ssid: n.ssid, signal: n.signal, security: n.security, inUse: n.ssid === this.current && !this.connecting, saved: n.saved, simulated: true }));
  }

  async connect(session: AdminSession, ssid: string, password: string | null) {
    await this.step(200);
    this.check(session);
    if (this.connecting) throw new AgentError('busy');
    const network = this.networksList.find((n) => n.ssid === ssid);
    if (!network || !isValidSsid(ssid)) throw new AgentError('invalid_request');
    const secured = network.security === 'wpa2' || network.security === 'wpa3';
    if (secured && !network.saved && (password === null || wifiPasswordProblem(password) !== null)) throw new AgentError('invalid_request');
    return this.begin(network);
  }

  async reconnect(session: AdminSession, ssid: string) {
    await this.step(200);
    this.check(session);
    if (this.connecting) throw new AgentError('busy');
    const network = this.networksList.find((n) => n.ssid === ssid && n.saved);
    if (!network) throw new AgentError('invalid_request');
    return this.begin(network);
  }

  async attempt(session: AdminSession, attemptId: string): Promise<AttemptState> {
    await this.step(150);
    this.check(session);
    const attempt = this.attempts.get(attemptId);
    if (!attempt) throw new AgentError('invalid_request');
    if (this.now() < attempt.readyAt) return { state: 'connecting' };
    this.settle();
    return attempt.result;
  }

  async disconnect(session: AdminSession) {
    await this.step(300);
    this.check(session);
    if (this.connecting) throw new AgentError('busy');
    this.current = null;
    this.connectivity = 'none';
  }

  // Starts an attempt; its outcome is applied when it becomes ready.
  private begin(network: SimNetwork): { attemptId: string } {
    const previous = this.current;
    const id = `attempt-${++this.counter}`;
    const durations = { ok: 2500, limited: 2500, wrong_password: 2000, timeout: 4000, unsupported: 500 };
    let result: AttemptState;
    let apply: () => void;
    if (network.outcome === 'ok' || network.outcome === 'limited') {
      const connectivity: Connectivity = network.outcome === 'ok' ? 'full' : 'limited';
      result = { state: 'connected', connectivity };
      apply = () => {
        this.current = network.ssid;
        this.connectivity = connectivity;
        network.saved = network.security !== 'open' || network.saved;
      };
    } else {
      const reason = network.outcome === 'unsupported' ? 'unsupported' : network.outcome;
      result = { state: 'failed', reason, previousRestored: previous !== null };
      apply = () => {
        this.current = previous; // rollback: the previous network is restored
      };
    }
    this.connecting = true;
    this.attempts.set(id, { readyAt: this.now() + durations[network.outcome], result, apply, applied: false });
    return { attemptId: id };
  }

  // Apply each finished attempt exactly once.
  private settle(): void {
    for (const attempt of this.attempts.values()) {
      if (!attempt.applied && this.now() >= attempt.readyAt) {
        attempt.apply();
        attempt.applied = true;
        this.connecting = false;
      }
    }
  }
}
