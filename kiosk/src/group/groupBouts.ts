// Bout analysis for one slot through the pose client (GET /v1/bout/<slot>/<E>/<from>/<to>;
// CONTRACT section 2). Same parser and rules as monitoring/boutAnalysis.ts;
// never throws: any failure is "unavailable".

import { analysisPath, parseBoutResult, toServiceSeconds, type BoutResult } from '../monitoring/boutAnalysis.ts';
import { serviceClockOffset, type PoseClient, type Slot } from '../mira2/poseClient.ts';

export async function analyzeSlotBout(
  client: PoseClient,
  target: { code: string; slot: Slot },
  startMs: number,
  endMs: number,
  now: () => number = () => Date.now(),
): Promise<BoutResult> {
  if (!(endMs > startMs)) return parseBoutResult(null);
  const offset = await serviceClockOffset(client, now);
  if (offset === null) return parseBoutResult(null);
  const path = analysisPath('bout', target, toServiceSeconds(startMs, offset), toServiceSeconds(endMs, offset));
  let r = await client.get(path, 30_000);
  if (r.status === 429) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    r = await client.get(path, 30_000);
  }
  return parseBoutResult(r.status === 200 ? r.body : null);
}
