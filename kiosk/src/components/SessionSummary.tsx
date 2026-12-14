// Final session summary, shown after the server confirmed complete_session.
// Each exercise shows what the kiosk actually knows: values confirmed in this
// run, "saved — not available here" after a reload, or Skipped. Missing values
// are never shown as zero.

import { buildSessionSummary, prescribedTotalRepetitions, type RecordedResult } from '../execution/exerciseResults';
import { PROGRESS_SOURCE_LABELS } from '../execution/exerciseProgress';
import { exerciseTitle } from '../lib/format';
import type { KioskSessionExercise } from '../types';
import { useAssistantContext, useVoiceCommands } from '../voice/registry';
import { Icon } from './Icon';

interface Props {
  exercises: KioskSessionExercise[];
  results: Readonly<Record<number, RecordedResult>>;
  completed: number;
  skipped: number;
  total: number;
  onFinish: () => void;
}

export function SessionSummary({ exercises, results, completed, skipped, total, onFinish }: Props) {
  useVoiceCommands([{ id: 'finish', run: onFinish }]);
  useAssistantContext({ screen: 'session summary' });
  const rows = buildSessionSummary(exercises, results);
  const sources = new Set(rows.flatMap((row) => (row.kind === 'completed' ? [row.result.source] : [])));
  return (
    <main className="screen summary-screen">
      <header className="summary-head">
        <span className="complete-check">
          <Icon name="check" />
        </span>
        <div>
          <h1 className="display">Session Complete</h1>
          <p className="lead">
            Great work. {completed} of {total} exercises completed{skipped > 0 ? ` · ${skipped} skipped` : ''}.
          </p>
        </div>
      </header>

      <section className="card summary-card" aria-label="Exercise summary">
        <ol className="summary-list">
          {rows.map((row) => (
            <li key={row.exercise.sequenceNumber} className={`summary-row summary-${row.kind}`}>
              <span className="summary-name">
                {exerciseTitle(row.exercise)}
              </span>
              {row.kind === 'completed' ? (
                <>
                  <span className="summary-figures">
                    {row.result.setsCompleted} of {row.result.prescribedSets} sets ·{' '}
                    {row.result.repetitionsCompleted} of{' '}
                    {prescribedTotalRepetitions(row.result.prescribedSets, row.result.prescribedRepetitions)} repetitions
                  </span>
                  <span className="summary-status summary-status-completed">Completed</span>
                </>
              ) : row.kind === 'completed-unavailable' ? (
                <>
                  <span className="summary-figures summary-figures-missing">
                    Saved earlier — values not available on this kiosk
                  </span>
                  <span className="summary-status summary-status-completed">Completed</span>
                </>
              ) : row.kind === 'skipped' ? (
                <>
                  <span className="summary-figures summary-figures-missing">Not performed</span>
                  <span className="summary-status summary-status-skipped">Skipped</span>
                </>
              ) : (
                <>
                  <span className="summary-figures summary-figures-missing">Not finished</span>
                  <span className="summary-status summary-status-skipped">Not finished</span>
                </>
              )}
            </li>
          ))}
        </ol>
        <div className="summary-foot">
          {[...sources].map((source) => (
            <span key={source} className="summary-source">
              Counts: {PROGRESS_SOURCE_LABELS[source]}
            </span>
          ))}
          <span className="summary-quality">
            {/* True whether or not this session was scored (scores appear per exercise). */}
            Movement quality: shown after each exercise when MIRA could assess it — an AI estimate for your therapist, not a diagnosis.
          </span>
        </div>
      </section>

      <footer className="action-bar">
        <span />
        <button className="btn btn-primary btn-lg action-primary" onClick={onFinish}>
          Finish <Icon name="arrowRight" />
        </button>
      </footer>
    </main>
  );
}
