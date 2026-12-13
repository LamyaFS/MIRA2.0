// Which network agent the kiosk uses. Pure rules (tested without a browser):
// - Production builds ALWAYS use the real HTTP agent; the simulation can never
//   be selected there, whatever the environment says.
// - The agent address must be on this device (loopback); anything else falls
//   back to the default local address, so the kiosk never sends PINs or Wi-Fi
//   passwords off the robot.
// - Development builds use the simulation only when explicitly enabled.

export const DEFAULT_AGENT_URL = 'http://127.0.0.1:8765';

export type AgentChoice = { kind: 'http'; baseUrl: string } | { kind: 'simulated'; devPin: string | null };

export interface AgentEnv {
  production: boolean;
  mock?: string;
  agentUrl?: string;
  devPin?: string;
}

export function isLoopbackUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]') && url.pathname === '/' && !url.search && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function chooseAgent(env: AgentEnv): AgentChoice {
  const baseUrl = env.agentUrl && isLoopbackUrl(env.agentUrl) ? env.agentUrl.replace(/\/+$/, '') : DEFAULT_AGENT_URL;
  if (env.production) return { kind: 'http', baseUrl };
  if (env.mock === 'true') return { kind: 'simulated', devPin: env.devPin?.trim() || null };
  return { kind: 'http', baseUrl };
}
