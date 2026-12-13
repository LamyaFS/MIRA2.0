// Opening screen: the full approved MIRA design. Shown on every fresh launch
// for at least 2 s and until the session/onboarding status has resolved
// (the gate is applied in app/_layout.tsx; see SplashGate).
import { BrandedSplash } from '@/components/branding/BrandedSplash';

export default function Index() {
  return <BrandedSplash />;
}
