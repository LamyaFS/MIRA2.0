// Shown only after the server has confirmed complete_exercise. Reports the
// accepted sets and repetitions against the therapist's prescription, and —
// separately — that movement quality is not available. It never calls the
// backend itself; Continue goes back to the SessionRunner.

import type { ScoredBout } from '../execution/aiScores';
import type { RecordedResult } from '../execution/exerciseResults';
import { prescribedTotalRepetitions } from '../execution/exerciseResults';
import { dose, exerciseTitle } from '../lib/format';
import type { KioskSessionExercise } from '../types';
import { useAssistantContext, useVoiceCommands } from '../voice/registry';
import { ExerciseImage } from './ExerciseImage';
import { Icon } from './Icon';
import { AiScoreCard, MovementQualityCard, SourceTag, Tally } from './ProgressParts';

interface Props {
  exercise: KioskSessionExercise;
  index: number;
  total: number;
  result: RecordedResult | null; // null: completed, but the saved values were not confirmed to this kiosk
  isLast: boolean;
  // The exercise that "Next Exercise" opens (null on the last one).
  next?: KioskSessionExercise | null;
  scores?: readonly ScoredBout[];
  busy: boolean;
  error: string | null;
  onContinue: () => void;
}

export function ExerciseResultScreen({ exercise, index, total, result, isLast, next, scores, busy, error, onContinue }: Props) {
  useVoiceCommands([{ id: 'next', run: onContinue, enabled: !busy }]);
  useAssistantContext({ screen: 'exercise result' });
  return (
    <main className="screen results">
      <header className="results-head">
        <ExerciseImage code={exercise.code} className="results-thumb" />
        <div>
          <p className="exercise-count">
            Exercise {index} of {total}
          </p>
          <h1 className="exercise-heading exercise-heading-lg">
            {exerciseTitle(exercise)}
          </h1>
        </div>
        <span className="results-badge">
          <Icon name="check" /> Exercise completed
        </span>
      </header>

      <section className="card results-card" aria-labelledby="results-title">
        <div className="results-card-head">
          <h2 id="results-title" className="card-heading">
            Completed
          </h2>
          {result ? <SourceTag source={result.source} /> : null}
        </div>
        {result ? (
          <>
            <div className="tallies tallies-lg">
              <Tally label="Sets completed" done={result.setsCompleted} target={result.prescribedSets} />
              <Tally
                label="Repetitions completed"
                done={result.repetitionsCompleted}
                target={prescribedTotalRepetitions(result.prescribedSets, result.prescribedRepetitions)}
              />
            </div>
            <p className="results-note">
              <Icon name="checkCircle" /> Saved to this session. Targets set by your therapist:{' '}
              {result.prescribedSets} × {result.prescribedRepetitions}.
            </p>
          </>
        ) : (
          <p className="results-note">
            This exercise is recorded as completed. Its saved sets and repetitions are not available on this screen.
          </p>
        )}
      </section>

      {scores ? <AiScoreCard items={scores} variant="result" /> : <MovementQualityCard variant="result" />}

      <footer className="action-bar">
        {error ? (
          <p className="message message-error action-bar-error" role="alert">
            {error}
          </p>
        ) : null}
        {next && !isLast ? (
          <div className="results-next" aria-label={`Up next: ${exerciseTitle(next)}, ${dose(next)}`}>
            <ExerciseImage code={next.code} className="results-next-thumb" />
            <span className="results-next-text">
              <span className="results-next-label">Up next</span>
              <span className="results-next-name">{exerciseTitle(next)}</span>
              <span className="results-next-dose">{dose(next)}</span>
            </span>
          </div>
        ) : (
          <span />
        )}
        <button className="btn btn-primary btn-lg action-primary" onClick={onContinue} disabled={busy}>
          {busy ? 'Saving…' : isLast ? 'Finish Session' : 'Next Exercise'} <Icon name="arrowRight" />
        </button>
      </footer>
    </main>
  );
}
