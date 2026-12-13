// "Watch Demonstration" after a set that did not look like the exercise: the
// existing demonstration video in an overlay, closed with Back.

import { ExerciseVideo } from './ExerciseVideo';
import { Icon } from './Icon';

export function DemoOverlay({ code, name, onClose }: { code: string; name: string; onClose: () => void }) {
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="demo-overlay-title">
      <div className="card demo-overlay-card">
        <h2 id="demo-overlay-title" className="dialog-title">
          {name}
        </h2>
        <div className="demo-overlay-media">
          <ExerciseVideo code={code} name={name} />
        </div>
        <button className="btn btn-primary btn-lg" onClick={onClose}>
          <Icon name="arrowLeft" /> Back
        </button>
      </div>
    </div>
  );
}
