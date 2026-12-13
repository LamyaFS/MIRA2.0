// Which Mira2Api the MIRA 2.0 screens use: the real one (Edge Functions + local
// pose service) unless the development mock preview provides another.

import { createContext, useContext } from 'react';

import { realApi } from '../services/mira2';
import type { Mira2Api } from './api';

export const Mira2ApiContext = createContext<Mira2Api | null>(null);

export function useMira2Api(): Mira2Api {
  return useContext(Mira2ApiContext) ?? realApi();
}

// A fresh opaque key (attempt keys, participant session keys).
export function newKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}
