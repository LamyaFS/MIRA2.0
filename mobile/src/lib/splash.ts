// Native splash control. The native splash stays up only until the JS opening
// screen (the full MIRA design) has drawn; it is never held longer. The
// minimum branded presentation time lives in the in-app opening screen
// (src/components/branding/SplashGate.tsx), not here.

import * as SplashScreen from 'expo-splash-screen';

let hidden = false;

export function keepNativeSplash() {
  SplashScreen.setOptions({ duration: 250, fade: true });
  void SplashScreen.preventAutoHideAsync().catch(() => undefined);
}

export function hideNativeSplash() {
  if (hidden) return;
  hidden = true;
  void SplashScreen.hideAsync().catch(() => undefined);
}
