// Opening screen: the full approved MIRA design, shown on every fresh launch
// for at least MIN_SPLASH_MS (see SplashGate) and until routing has resolved.
// It follows the native splash (a centred MIRA logo, see app.json). No spinner
// or overlay: the artwork stays clean for the whole presentation.
//
// Scaling: fills the screen ("cover") with explicitly computed dimensions, so
// it adapts to every device and is never stretched or drawn at its raw pixel
// size. Only the decorative wave margins are trimmed: the zoom is capped so
// at least MIN_VISIBLE_FRACTION of each axis stays visible, keeping the logo
// and tagline (central ~54% width, ~28% height) fully on screen even on very
// narrow devices. Any spare space then uses SPLASH_BACKGROUND.

import { useEffect } from 'react';
import { Image, StyleSheet, useWindowDimensions, View } from 'react-native';

import { BRAND_NAME, BRAND_TAGLINE, brandImages, SPLASH_BACKGROUND } from '@/constants/branding';
import { hideNativeSplash } from '@/lib/splash';

import { useSplashGate } from './SplashGate';

// Hide the native splash even if the image load event never arrives.
const NATIVE_SPLASH_FALLBACK_MS = 1000;
const MIN_VISIBLE_FRACTION = 0.65;

export function BrandedSplash() {
  const { width, height } = useWindowDimensions();
  const { startMinimumTimer } = useSplashGate();

  // The minimum presentation timer starts when the opening screen mounts.
  useEffect(() => startMinimumTimer(), [startMinimumTimer]);

  useEffect(() => {
    const timer = setTimeout(hideNativeSplash, NATIVE_SPLASH_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, []);

  const { width: imageWidth, height: imageHeight } = brandImages.splash;
  const containScale = Math.min(width / imageWidth, height / imageHeight);
  const coverScale = Math.max(width / imageWidth, height / imageHeight);
  const scale = Math.min(coverScale, containScale / MIN_VISIBLE_FRACTION);

  return (
    <View
      style={styles.container}
      accessible
      accessibilityRole="image"
      accessibilityLabel={`${BRAND_NAME} — ${BRAND_TAGLINE}`}
    >
      <Image
        source={brandImages.splash.source}
        style={{ width: imageWidth * scale, height: imageHeight * scale }}
        resizeMode="contain"
        fadeDuration={0}
        onLoadEnd={hideNativeSplash}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: SPLASH_BACKGROUND,
  },
});
