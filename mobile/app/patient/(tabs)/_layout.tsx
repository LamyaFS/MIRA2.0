// Patient bottom tabs: Home, Exercises, Progress, Profile.

import { Tabs } from 'expo-router';

import { tabIcon } from '@/components/tabIcon';
import { colors } from '@/theme';

// Open the Home tab first (this layout has no index route).
export const unstable_settings = { initialRouteName: 'home' };

export default function PatientTabsLayout() {
  return (
    <Tabs
      screenOptions={{
        headerShown: false, // screens render their own large titles
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textSubtle,
        tabBarStyle: { backgroundColor: colors.surface, borderTopColor: colors.borderSoft },
        tabBarLabelStyle: { fontSize: 12, fontWeight: '600' },
      }}
    >
      <Tabs.Screen name="home" options={{ title: 'Home', tabBarIcon: tabIcon('home-outline') }} />
      <Tabs.Screen name="exercises" options={{ title: 'Exercises', tabBarIcon: tabIcon('barbell-outline') }} />
      <Tabs.Screen name="progress" options={{ title: 'Progress', tabBarIcon: tabIcon('stats-chart-outline') }} />
      <Tabs.Screen name="profile" options={{ title: 'Profile', tabBarIcon: tabIcon('person-outline') }} />
    </Tabs>
  );
}
