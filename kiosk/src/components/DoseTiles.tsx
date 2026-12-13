// Prescribed sets, repetitions per set and rest between sets (preparation and
// countdown). The rest tile is shown only when the therapist set a rest.

import type { KioskSessionExercise } from '../types';
import { Icon } from './Icon';

export function DoseTiles({ exercise, compact = false }: { exercise: KioskSessionExercise; compact?: boolean }) {
  const tiles = [
    { icon: 'dumbbell' as const, label: 'Sets', value: String(exercise.prescribedSets) },
    { icon: 'repeat' as const, label: 'Reps per set', value: String(exercise.prescribedRepetitions) },
    ...(exercise.prescribedRestSeconds > 0
      ? [{ icon: 'pause' as const, label: 'Rest between sets', value: `${exercise.prescribedRestSeconds} s` }]
      : []),
  ];
  return (
    <div className={`dose-tiles ${compact ? 'dose-tiles-compact' : ''}`}>
      {tiles.map((tile) => (
        <div key={tile.label} className="dose-tile">
          <span className="icon-circle">
            <Icon name={tile.icon} />
          </span>
          <span className="dose-tile-text">
            <span className="dose-tile-label">{tile.label}</span>
            <span className="dose-tile-value">{tile.value}</span>
          </span>
        </div>
      ))}
    </div>
  );
}
