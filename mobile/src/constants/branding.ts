// Approved MIRA visual identity (assets/branding/).
//   mira-splash.png  the full approved design (opening screen), 941 x 1672.
//   mira-logo.png    pixel crop of the symbol, wordmark and tagline.
//   mira-mark.png    pixel crop of the symbol and wordmark.
// The crops are taken from the approved image (white made transparent so they
// blend into light backgrounds); nothing is redrawn.

import type { ImageSourcePropType } from 'react-native';

interface BrandImage {
  source: ImageSourcePropType;
  width: number;
  height: number;
}

export const BRAND_NAME = 'MIRA';
export const BRAND_TAGLINE = 'Mobile Interactive Rehabilitation Assessment';

// Opening screen background behind the letterboxed design: the light blue of
// the artwork's top/bottom edges (#E7F0FB / #DFEFFD), so the margins blend in.
export const SPLASH_BACKGROUND = '#E4F0FC';

export const brandImages = {
  splash: { source: require('../../assets/branding/mira-splash.png'), width: 941, height: 1672 },
  logo: { source: require('../../assets/branding/mira-logo.png'), width: 522, height: 479 },
  mark: { source: require('../../assets/branding/mira-mark.png'), width: 522, height: 443 },
} as const satisfies Record<string, BrandImage>;
