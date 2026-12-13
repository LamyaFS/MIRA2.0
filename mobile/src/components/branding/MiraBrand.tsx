// Reusable MIRA brand mark from the approved visual identity.
//   standard: symbol + wordmark + tagline (login).
//   compact:  symbol + wordmark (onboarding, error and loading screens).
// Main patient/therapist screens keep their functional headers instead.

import { Image, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { BRAND_NAME, BRAND_TAGLINE, brandImages } from '@/constants/branding';

type Variant = 'standard' | 'compact';

// Display widths chosen so the bitmap is never scaled up far (no blur).
const WIDTH: Record<Variant, number> = { standard: 240, compact: 112 };

interface Props {
  variant?: Variant;
  style?: StyleProp<ViewStyle>;
}

export function MiraBrand({ variant = 'standard', style }: Props) {
  const image = variant === 'standard' ? brandImages.logo : brandImages.mark;
  const width = WIDTH[variant];

  return (
    <View
      style={[styles.container, style]}
      accessible
      accessibilityRole="image"
      accessibilityLabel={`${BRAND_NAME} — ${BRAND_TAGLINE}`}
    >
      <Image
        source={image.source}
        // Explicit width AND height: with aspectRatio alone, some layouts
        // (e.g. inside a centered card) fall back to the bitmap's own size.
        style={{ width, height: Math.round((width * image.height) / image.width) }}
        resizeMode="contain"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { alignItems: 'center' },
});
