// Exercise illustration (bundled E1–E5 images) with a neutral fallback.

import { useState } from 'react';

import { exerciseImage } from '../lib/exerciseMedia';

export function ExerciseImage({ code, className }: { code: string; className: string }) {
  const [failed, setFailed] = useState(false);
  const image = exerciseImage(code);
  if (!image || failed) {
    return (
      <div className={`${className} image-fallback`} aria-hidden>
        ●
      </div>
    );
  }
  return <img className={className} src={image} alt="" onError={() => setFailed(true)} />;
}
