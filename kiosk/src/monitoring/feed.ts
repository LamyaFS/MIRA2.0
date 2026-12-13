// Where predictions come from. Production: the local pose service over HTTP
// (loopback only). Development: an optional simulation (simulatedFeed.ts),
// loaded only inside an import.meta.env.DEV branch so it never ships.

import { parsePrediction, type Prediction } from './types.ts';

export interface PredictionFeed {
  readonly kind: 'http' | 'simulated';
  // The newest window, or null when there is none yet. Throws when the
  // service cannot be reached (the engine then pauses as "waiting").
  latest(): Promise<Prediction | null>;
}

const TIMEOUT_MS = 2000;

export class FeedUnavailable extends Error {}

export function createHttpFeed(baseUrl: string, fetchImpl: typeof fetch = (...args) => fetch(...args)): PredictionFeed {
  const url = `${baseUrl.replace(/\/+$/, '')}/v1/prediction`;
  return {
    kind: 'http',
    async latest() {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: 'GET',
          headers: { 'X-MIRA-Agent': '1' }, // required by the service (CSRF guard)
          credentials: 'omit',
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
          signal: controller.signal,
        });
      } catch {
        throw new FeedUnavailable();
      } finally {
        clearTimeout(timer);
      }
      if (response.status === 204) return null;
      if (!response.ok) throw new FeedUnavailable();
      try {
        return parsePrediction(await response.json());
      } catch {
        return null;
      }
    },
  };
}
