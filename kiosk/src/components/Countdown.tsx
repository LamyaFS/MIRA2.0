// "Get Ready" countdown: 3, 2, 1, Begin — one step per second, announced to
// assistive technology. Cancelling returns to preparation; the exercise was
// already started on the server and starting it again is a safe retry.

import { useEffect, useState } from 'react';

import { exerciseTitle } from '../lib/format';
import type { KioskSessionExercise } from '../types';
import { DoseTiles } from './DoseTiles';
import { ExerciseImage } from './ExerciseImage';
import { useVoiceCommands } from '../voice/registry';
import { Icon, type IconName } from './Icon';

const STEPS = ['3', '2', '1', 'Begin'];
const STEP_MS = 1000;

const TIPS: { icon: IconName; title: string; text: string }[] = [
  { icon: 'standing', title: 'Position yourself', text: 'Stand in a comfortable position with enough space to move safely.' },
  { icon: 'posture', title: 'Keep good posture', text: 'Follow the exercise instructions.' },
  { icon: 'dumbbell', title: 'Move at a comfortable pace', text: 'Focus on controlled movements.' },
];

interface Props {
  exercise: KioskSessionExercise;
  index: number;
  total: number;
  onDone: () => void;
  onCancel: () => void;
}

export function Countdown({ exercise, index, total, onDone, onCancel }: Props) {
  const [step, setStep] = useState(0);
  const last = step === STEPS.length - 1;
  useVoiceCommands([{ id: 'cancel-countdown', run: onCancel, enabled: !last }]);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (step < STEPS.length - 1) setStep(step + 1);
      else onDone();
    }, STEP_MS);
    return () => clearTimeout(timer);
  }, [step, onDone]);

  return (
    <main className="screen countdown-screen">
      <aside className="card cd-exercise" aria-label="Current exercise">
        <p className="exercise-count">
          Exercise {index} of {total}
        </p>
        <h2 className="exercise-heading">
          {exerciseTitle(exercise)}
        </h2>
        <ExerciseImage code={exercise.code} className="cd-image" />
        <DoseTiles exercise={exercise} compact />
      </aside>

      <section className="cd-center">
        <h1 className="display display-xl">Get Ready</h1>
        <p className="lead">
          The exercise will start in a few seconds.
          <br />
          Follow the instructions and begin when ready.
        </p>
        <div className={`ring ${last ? 'ring-go' : ''}`}>
          <svg viewBox="0 0 100 100" aria-hidden="true">
            <circle className="ring-track" cx="50" cy="50" r="44" />
            {/* Keyed by step so the sweep restarts every second. */}
            <circle key={step} className="ring-progress" cx="50" cy="50" r="44" pathLength={100} />
          </svg>
          <span className="ring-value" aria-live="assertive">
            {STEPS[step]}
          </span>
        </div>
        <button className="btn btn-primary btn-lg cd-cancel" onClick={onCancel} disabled={last}>
          <Icon name="xCircle" /> Cancel Countdown
        </button>
      </section>

      <aside className="card cd-tips" aria-labelledby="tips-title">
        <h2 id="tips-title" className="card-heading">
          Tips for a good session
        </h2>
        <ul className="tips">
          {TIPS.map((tip) => (
            <li key={tip.title} className="tip">
              <span className="icon-circle">
                <Icon name={tip.icon} />
              </span>
              <span>
                <strong className="tip-title">{tip.title}</strong>
                <span className="tip-text">{tip.text}</span>
              </span>
            </li>
          ))}
        </ul>
      </aside>
    </main>
  );
}
