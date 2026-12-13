// React hook around SpokenGuidanceController. Speech is OFF until the user
// taps Listen; it stops on unmount (leaving the screen), when the tab or
// window is hidden, and whenever the caller calls stop().

import { useCallback, useEffect, useState } from 'react';

import {
  browserSpeechEngine,
  SpokenGuidanceController,
  type SpeechEngine,
  type SpeechState,
} from './spokenGuidance';

export function useSpokenGuidance(segments: string[], engine: SpeechEngine | null = browserSpeechEngine()) {
  const [state, setState] = useState<SpeechState>('idle');
  // Created once per mounted screen (lazy initialiser); setState is stable.
  const [controller] = useState(() => new SpokenGuidanceController(engine, setState));

  useEffect(() => {
    const stopIfHidden = () => {
      if (document.visibilityState === 'hidden') controller.stop();
    };
    const stopNow = () => controller.stop();
    document.addEventListener('visibilitychange', stopIfHidden);
    window.addEventListener('pagehide', stopNow);
    return () => {
      document.removeEventListener('visibilitychange', stopIfHidden);
      window.removeEventListener('pagehide', stopNow);
      controller.stop(); // leaving the screen always silences guidance
    };
  }, [controller]);

  const listen = useCallback(() => controller.speak(segments), [controller, segments]);
  const stop = useCallback(() => controller.stop(), [controller]);

  return {
    supported: controller.supported,
    speaking: state === 'speaking',
    unavailable: state === 'unavailable',
    listen,
    repeat: listen,
    stop,
    hasContent: segments.length > 0,
  };
}
