// MIRA design tokens: modern, clean healthcare look (see the MIRA UI reference).

import { Platform, type ViewStyle } from 'react-native';

export const colors = {
  background: '#F7F9FC',
  surface: '#FFFFFF',
  primary: '#1F6FEB',
  primaryPressed: '#1858BD',
  primaryMuted: '#E8F0FD',
  primarySoft: '#F2F7FF',
  text: '#0F1B2D',
  textMuted: '#5B6B82',
  textSubtle: '#8A97AB',
  border: '#D9E1EC',
  borderSoft: '#E9EEF5',
  danger: '#C62828',
  dangerMuted: '#FDECEC',
  success: '#2E7D32',
  successMuted: '#E8F5E9',
  warning: '#B26A00',
  warningMuted: '#FFF4E0',
  white: '#FFFFFF',
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 32,
  xxl: 48,
} as const;

export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  pill: 999,
} as const;

export const typography = {
  title: { fontSize: 28, fontWeight: '700', color: colors.text },
  heading: { fontSize: 20, fontWeight: '600', color: colors.text },
  subheading: { fontSize: 16, fontWeight: '600', color: colors.text },
  body: { fontSize: 16, fontWeight: '400', color: colors.text },
  caption: { fontSize: 14, fontWeight: '400', color: colors.textMuted },
  small: { fontSize: 12, fontWeight: '400', color: colors.textMuted },
  label: { fontSize: 14, fontWeight: '600', color: colors.text },
} as const;

// Soft card shadow used across the app.
export const shadow: ViewStyle = Platform.select<ViewStyle>({
  ios: {
    shadowColor: '#0F1B2D',
    shadowOpacity: 0.06,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
  },
  default: { elevation: 2 },
}) ?? {};
