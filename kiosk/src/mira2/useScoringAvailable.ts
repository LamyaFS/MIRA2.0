// /v1/health "scoring", asked once per screen (null until known or when unknown).

import { useEffect, useState } from 'react';

import type { Mira2Api } from './api';
import { fetchScoringAvailable } from './scoring';

export function useScoringAvailable(api: Mira2Api, enabled: boolean): boolean | null {
  const [value, setValue] = useState<boolean | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void fetchScoringAvailable(api.pose).then((v) => active && setValue(v));
    return () => {
      active = false;
    };
  }, [api, enabled]);
  return enabled ? value : null;
}
