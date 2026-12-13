// Re-fetches screen data whenever the screen regains focus (e.g. returning
// from an editor, or switching back to a tab after a change elsewhere). The
// first focus is skipped because useAsyncResource already loads on mount.
// Refreshes keep the current data visible (no loading flash).

import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';

export function useRefreshOnFocus(...refreshers: (() => Promise<void>)[]) {
  // Latest refreshers without re-subscribing the focus effect on every render.
  const latest = useRef(refreshers);
  useEffect(() => {
    latest.current = refreshers;
  });

  const focusedOnce = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (focusedOnce.current) {
        for (const refresh of latest.current) void refresh();
      }
      focusedOnce.current = true;
    }, []),
  );
}
