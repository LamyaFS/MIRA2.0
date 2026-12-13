// Separate, subtle destructive Sign Out button with a confirmation dialog.
// Signing out happens only after confirmation; the existing AuthProvider
// signOut and central routing guard handle the rest (back to Login).

import { useState } from 'react';
import { Alert } from 'react-native';

import { useAuth } from '@/auth/AuthProvider';
import { PrimaryButton } from '@/components/PrimaryButton';

export function SignOutButton() {
  const { signOut } = useAuth();
  const [signingOut, setSigningOut] = useState(false);

  function confirmSignOut() {
    Alert.alert('Sign out?', 'Are you sure you want to sign out of MIRA?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Sign Out',
        style: 'destructive',
        onPress: async () => {
          setSigningOut(true);
          try {
            await signOut();
          } finally {
            setSigningOut(false);
          }
        },
      },
    ]);
  }

  return <PrimaryButton label="Sign Out" variant="danger" loading={signingOut} onPress={confirmSignOut} />;
}
