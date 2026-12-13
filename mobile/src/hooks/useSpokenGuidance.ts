// React hook for spoken exercise instructions (expo-speech, on-device).
// Off until Listen is tapped. Stops on unmount, when the screen loses focus
// (navigating away) and when the app leaves the foreground.

import { useFocusEffect } from 'expo-router';
import * as Speech from 'expo-speech';
import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';

import {
  SPEECH_LANGUAGE,
  SPEECH_RATE,
  SpokenGuidanceController,
  type SpeechEngine,
  type SpeechState,
} from '@/lib/spokenInstructions';

// Device text-to-speech. On iOS, useApplicationAudioSession: false lets the
// system manage a separate speech audio session (intended so guidance can be
// heard even when the app's own audio session would be silenced — this must
// be confirmed on a real iPhone with the silent switch on).
export const expoSpeechEngine: SpeechEngine = {
  speak(text, { onEnd, onError }) {
    Speech.speak(text, {
      language: SPEECH_LANGUAGE,
      rate: SPEECH_RATE,
      useApplicationAudioSession: false,
      onDone: onEnd,
      onError: () => onError(),
    });
  },
  cancel() {
    void Speech.stop();
  },
};

export function useSpokenGuidance(segments: string[], engine: SpeechEngine = expoSpeechEngine) {
  const [state, setState] = useState<SpeechState>('idle');
  // Created once per mounted screen (lazy initialiser); setState is stable.
  const [controller] = useState(() => new SpokenGuidanceController(engine, setState));

  // Unmount: always silence guidance.
  useEffect(() => () => controller.stop(), [controller]);

  // Navigating away (screen blurs) stops speech.
  useFocusEffect(
    useCallback(() => () => controller.stop(), [controller]),
  );

  // App to background / inactive (home button, call, lock) stops speech.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next !== 'active') controller.stop();
    });
    return () => subscription.remove();
  }, [controller]);

  const listen = useCallback(() => controller.speak(segments), [controller, segments]);
  const stop = useCallback(() => controller.stop(), [controller]);

  return { speaking: state === 'speaking', hasContent: segments.length > 0, listen, repeat: listen, stop };
}
