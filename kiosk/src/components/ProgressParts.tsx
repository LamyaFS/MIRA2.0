// Shared pieces of the live exercise and results screens: where the counts
// come from, counts against the prescription, and the movement-quality status.
// Nothing here measures, scores or tracks anything.

import { CURRENT_PROGRESS_SOURCE, PROGRESS_SOURCE_LABELS, type ProgressSource } from '../execution/exerciseProgress';
import { summarizeScores, type ScoredBout } from '../execution/aiScores';
import { MOVEMENT_QUALITY } from '../execution/exerciseResults';
import { EXPERIMENTAL_LABEL } from '../camera/cameras';
import { Icon } from './Icon';
import { scoresUnavailable, SCORES_UNAVAILABLE_TEXT } from '../mira2/scoring';
import { useMira2Api } from '../mira2/context';
import { useScoringAvailable } from '../mira2/useScoringAvailable';

export function SourceTag({ source = CURRENT_PROGRESS_SOURCE }: { source?: ProgressSource }) {
  return (
    <span className="source-tag">
      <Icon name="clipboard" /> {PROGRESS_SOURCE_LABELS[source]}
    </span>
  );
}

// "2 of 2" style figure: done against the therapist's target.
export function Tally({ label, done, target }: { label: string; done: number; target: number }) {
  return (
    <div className="tally">
      <span className="tally-label">{label}</span>
      <span className="tally-value">
        {done} <span className="tally-of">of {target}</span>
      </span>
    </div>
  );
}

// Neutral status card. "live": during the exercise; "result": afterwards.
export function MovementQualityCard({ variant }: { variant: 'live' | 'result' }) {
  const live = variant === 'live';
  return (
    <section className="card quality-card" aria-labelledby={`quality-${variant}`}>
      <h2 id={`quality-${variant}`} className="quality-title">
        <span className="icon-circle icon-circle-sm quality-icon">
          <Icon name="help" />
        </span>
        {live ? 'Movement tracking' : 'Movement quality'}
        <span className="quality-status">{live ? 'Not connected' : MOVEMENT_QUALITY.label}</span>
      </h2>
      <p className="quality-text">
        {live
          ? 'Automatic repetition counting, posture feedback and movement scoring are not available yet.'
          : MOVEMENT_QUALITY.explanation}
      </p>
    </section>
  );
}

// With no scorer installed (/v1/health "scoring": false, or every bout
// "unavailable") the card says so calmly: never 0, never a placeholder number.
export function AiScoreCard({ items, variant }: { items: readonly ScoredBout[]; variant: 'live' | 'result' }) {
  const summary = summarizeScores(items);
  const live = variant === 'live';
  const scoringAvailable = useScoringAvailable(useMira2Api(), live);
  if (summary.scored === 0 && scoresUnavailable(scoringAvailable, items.map((i) => i.result))) {
    return (
      <section className="card quality-card ai-score" aria-labelledby={`ai-score-${variant}`}>
        <h2 id={`ai-score-${variant}`} className="quality-title">
          <span className="icon-circle icon-circle-sm quality-icon">
            <Icon name="heartPulse" />
          </span>
          AI movement score
          <span className="quality-status">Not available</span>
        </h2>
        <p className="quality-text">{SCORES_UNAVAILABLE_TEXT}</p>
      </section>
    );
  }
  return (
    <section className="card quality-card ai-score" aria-labelledby={`ai-score-${variant}`}>
      <h2 id={`ai-score-${variant}`} className="quality-title">
        <span className="icon-circle icon-circle-sm quality-icon">
          <Icon name="heartPulse" />
        </span>
        {summary.experimental ? 'AI movement score — experimental estimate' : 'AI movement score'}
        <span className="quality-status">{summary.scored > 0 ? `${summary.scored} scored` : live ? 'Listening' : 'No score'}</span>
      </h2>
      {summary.experimental ? <p className="experimental-tag">{EXPERIMENTAL_LABEL} — saved as a test, not a clinical assessment.</p> : null}
      {summary.average === null ? (
        <p className="quality-text">
          {live
            ? scoringAvailable === true
              ? 'Say “done” after every 5 repetitions. MIRA scores each group of 5.'
              : 'Checking whether movement scores are available with this camera…'
            : items.length > 0
              ? 'These repetitions could not be scored.'
              : 'No AI score for this exercise yet.'}
        </p>
      ) : (
        <>
          <div className="ai-score-main">
            <span className="ai-score-value">{summary.average.toFixed(1)}</span>
            <span className="ai-score-of">/ 50{summary.spread === null ? '' : ` ± ${summary.spread.toFixed(1)}`}</span>
            {summary.lowConfidence ? <span className="ai-score-low">low confidence</span> : null}
          </div>
          <div className="ai-score-parts">
            <span>PO: —</span>
            <span>CF: —</span>
          </div>
        </>
      )}
      {summary.rows.length > 0 ? (
        <ul className="ai-score-list">
          {summary.rows.map((row, i) => (
            // A repeated set (Repeat Set) has two rows with the same label.
            <li key={`${i}-${row.label}`} className={row.low ? 'ai-score-low' : undefined}>
              {row.label}: {row.text}
              <span className="ai-score-har">{row.recognised}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {summary.average !== null ? (
        <p className="ai-score-note">
          {summary.experimental
            ? 'Experimental estimate from the laptop camera (MotionBERT 3-D lifting); not a clinical assessment.'
            : 'AI estimate for your therapist, not a diagnosis.'}
        </p>
      ) : null}
    </section>
  );
}
