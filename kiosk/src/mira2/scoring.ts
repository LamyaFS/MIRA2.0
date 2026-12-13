// Is movement scoring available on this system? (pure + one call). The MIRA15
// scorer may not be installed yet: the pose service then reports
// /v1/health "scoring": false and every bout comes back scored:false,
// reason "unavailable". Every workflow keeps working; the patient sees a calm
// note where scores would appear (never 0, never a placeholder number, never
// spoken), and a verified set is finalized with score_unavailable_reason
// "scoring_unavailable".

import type { BoutResult } from '../monitoring/boutAnalysis.ts';
import { isRecord, type PoseClient } from './poseClient.ts';

export const SCORES_UNAVAILABLE_TEXT = 'Movement scores are not available on this system yet.';
export const SCORING_UNAVAILABLE_REASON = 'scoring_unavailable';

// /v1/health: true / false when it says so; null when unknown (older service, no answer).
export function parseScoringFlag(body: unknown): boolean | null {
  return isRecord(body) && typeof body.scoring === 'boolean' ? body.scoring : null;
}

export async function fetchScoringAvailable(client: PoseClient): Promise<boolean | null> {
  const r = await client.get('/v1/health');
  return r.status === 200 ? parseScoringFlag(r.body) : null;
}

// Every bout so far came back "unavailable" (no scorer), and there is at least one.
export function allBoutsUnavailable(results: readonly Pick<BoutResult, 'scored'>[] | readonly BoutResult[]): boolean {
  return results.length > 0 && (results as BoutResult[]).every((r) => !r.scored && r.reason === 'unavailable');
}

// Scores are known to be unavailable: the service says so, or every bout says so.
export function scoresUnavailable(health: boolean | null | undefined, results: readonly BoutResult[]): boolean {
  return health === false || allBoutsUnavailable(results);
}

// The reason saved with a VERIFIED set that has no score.
export function verifiedScoreReason(health: boolean | null, results: readonly BoutResult[]): string | null {
  if (results.some((r) => r.scored)) return null;
  return scoresUnavailable(health, results) ? SCORING_UNAVAILABLE_REASON : null;
}
