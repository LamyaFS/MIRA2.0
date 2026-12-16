import type { BoutResult } from '../monitoring/boutAnalysis.ts';

// Spoken after each bout (patients hear their score: decided 2026-12-05).
// Kind and short; a low-confidence score is always called a rough estimate.
export const SCORE_BANDS: readonly { min: number; comment: string }[] = [
  { min: 40, comment: 'Great control, keep it up!' },
  { min: 30, comment: 'Good work. Try moving a little slower.' },
  { min: 0, comment: "Nice effort. Let's follow the video closely." },
];

export function scoreComment(ts: number): string {
  return (SCORE_BANDS.find((band) => ts >= band.min) ?? SCORE_BANDS[SCORE_BANDS.length - 1]!).comment;
}

export function scoreSpeech(result: BoutResult): string | null {
  if (result.scored) {
    // EXPERIMENTAL webcam estimate: never spoken as a score (it is not a valid
    // assessment); the screen shows it labelled "experimental estimate".
    if (result.experimental) return null;
    const score = Math.round(result.ts);
    if (result.lowConfidence) return `About ${score} out of 50. That's a rough estimate, as I couldn't see all of you.`;
    return `You scored ${score} out of 50. ${scoreComment(result.ts)}`;
  }
  switch (result.reason) {
    case 'not_visible':
      return "I couldn't see all of you that time. Please stay inside the camera view.";
    case 'two_people':
      return "I can see more than one person, so I couldn't score that.";
    case 'too_short':
      return 'That was a bit quick for me to score. Take your time.';
    default:
      return null;
  }
}
