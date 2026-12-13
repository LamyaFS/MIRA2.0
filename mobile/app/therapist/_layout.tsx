// Therapist area. Reachable only when the central guard resolves to 'therapist'.
// Data access is still enforced server-side by RLS and trusted functions.
// A Stack wraps the bottom tabs so detail screens open above the tab bar.

import { Stack } from 'expo-router';

import { colors } from '@/theme';

export const unstable_settings = { initialRouteName: '(tabs)' };

export default function TherapistLayout() {
  return (
    <Stack
      screenOptions={{
        headerTintColor: colors.primary,
        headerTitleStyle: { color: colors.text },
        headerShadowVisible: false,
        headerStyle: { backgroundColor: colors.background },
        headerBackTitle: 'Back',
      }}
    >
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="patients/[patientId]" options={{ title: 'Patient' }} />
      <Stack.Screen name="sessions/[sessionId]" options={{ title: 'Session Details' }} />
      <Stack.Screen name="groups/new" options={{ title: 'New Group Session' }} />
      <Stack.Screen name="groups/[groupId]" options={{ title: 'Group Session' }} />
      <Stack.Screen name="note-editor" options={{ title: 'Therapist Note' }} />
      <Stack.Screen name="prescription-editor" options={{ title: 'Prescription' }} />
      <Stack.Screen name="add-patient" options={{ title: 'Add Patient' }} />
      <Stack.Screen name="edit-profile" options={{ title: 'My Information' }} />
      <Stack.Screen name="change-password" options={{ title: 'Change Password' }} />
      <Stack.Screen name="help" options={{ title: 'Help & Support' }} />
      <Stack.Screen name="about" options={{ title: 'About MIRA' }} />
      <Stack.Screen name="privacy" options={{ title: 'Privacy & Security' }} />
    </Stack>
  );
}
