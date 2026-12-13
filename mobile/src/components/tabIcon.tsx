import Ionicons from '@expo/vector-icons/Ionicons';
import type { ColorValue } from 'react-native';

type IconName = keyof typeof Ionicons.glyphMap;

// Builds a tabBarIcon renderer for Expo Router <Tabs>.
export function tabIcon(name: IconName) {
  return function TabIcon({ color, size }: { color: ColorValue; size: number }) {
    // React Native 0.88's ColorValue also allows numbers and null, which Ionicons does not.
    return <Ionicons name={name} color={typeof color === 'number' || color == null ? undefined : color} size={size} />;
  };
}
