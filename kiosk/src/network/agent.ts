// Creates the kiosk's network agent once. The simulated agent is imported only
// inside an `import.meta.env.DEV` branch, so Vite removes it (and all of its
// development data) from production builds.

import { chooseAgent } from './agentSelection.ts';
import { createHttpAgent } from './httpAgent.ts';
import type { NetworkAgent } from './types.ts';

let agentPromise: Promise<NetworkAgent> | null = null;

export function loadNetworkAgent(): Promise<NetworkAgent> {
  agentPromise ??= (async () => {
    const choice = chooseAgent({
      production: import.meta.env.PROD,
      mock: import.meta.env.VITE_MIRA_NETWORK_MOCK,
      agentUrl: import.meta.env.VITE_MIRA_NETWORK_AGENT_URL,
      devPin: import.meta.env.VITE_MIRA_DEV_ADMIN_PIN,
    });
    if (import.meta.env.DEV && choice.kind === 'simulated') {
      const { SimulatedAgent } = await import('./simulatedAgent.ts');
      return new SimulatedAgent({ devPin: choice.devPin });
    }
    return createHttpAgent(choice.kind === 'http' ? choice.baseUrl : 'http://127.0.0.1:8765');
  })();
  return agentPromise;
}
