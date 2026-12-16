// MIRA 2.0 voice settings on the dashboard: microphone on/off, MIRA's voice on/off and the
// language. Kept in localStorage so they survive a reload, and always visible on screen.
// Microphone off is enforced by the voice service (POST /v1/voice/state), not only here.

export type VoiceLanguage = 'en' | 'ar';

export interface VoicePrefs {
  micOn: boolean;
  voiceOn: boolean;
  language: VoiceLanguage;
}

export const DEFAULT_PREFS: VoicePrefs = { micOn: true, voiceOn: true, language: 'en' };
const STORAGE_KEY = 'mira.voice.prefs';

interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function parsePrefs(raw: string | null): VoicePrefs {
  if (!raw) return DEFAULT_PREFS;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    return {
      micOn: typeof value.micOn === 'boolean' ? value.micOn : DEFAULT_PREFS.micOn,
      voiceOn: typeof value.voiceOn === 'boolean' ? value.voiceOn : DEFAULT_PREFS.voiceOn,
      language: value.language === 'ar' ? 'ar' : 'en',
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

let current: VoicePrefs | null = null;
const listeners = new Set<(prefs: VoicePrefs) => void>();

export function getPrefs(store: Storage | null = storage()): VoicePrefs {
  if (current === null) current = parsePrefs(store?.getItem(STORAGE_KEY) ?? null);
  return current;
}

export function setPrefs(change: Partial<VoicePrefs>, store: Storage | null = storage()): VoicePrefs {
  current = { ...getPrefs(store), ...change };
  try {
    store?.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    // private mode or full storage: the setting still applies until reload
  }
  for (const listener of listeners) listener(current);
  return current;
}

export function onPrefs(listener: (prefs: VoicePrefs) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// For tests only.
export function resetPrefsForTest(): void {
  current = null;
  listeners.clear();
}

// Tells the voice service whether the microphone is on, whether MIRA is speaking (echo gate) and
// which language the patient speaks (routes Whisper).
export async function postVoiceState(
  baseUrl: string,
  state: { micEnabled?: boolean; speaking?: boolean; language?: VoiceLanguage },
  fetchImpl: typeof fetch = (...args) => fetch(...args),
): Promise<boolean> {
  try {
    const response = await fetchImpl(`${baseUrl}/v1/voice/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-MIRA-Agent': '1' },
      body: JSON.stringify(state),
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
    return response.ok;
  } catch {
    return false;
  }
}

// Fixed phrases used when the assistant cannot be reached (same wording as the assistant service).
export const OFFLINE_PHRASE: Record<VoiceLanguage, string> = {
  en: "I can't chat right now, but I can still follow simple commands like start, next or repeat.",
  ar: 'لا أستطيع المحادثة الآن، لكن ما زلت أفهم الأوامر البسيطة مثل ابدأ أو التالي أو أعد.',
};

export const STAFF_ALERT_TEXT: Record<VoiceLanguage, string> = {
  en: 'Staff alert: a patient reported feeling unwell. Please check on them now.',
  ar: 'تنبيه للفريق: أحد المرضى أبلغ أنه لا يشعر بخير. يرجى التحقق منه الآن.',
};
