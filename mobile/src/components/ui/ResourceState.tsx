// Standard loading / error handling for a data-backed screen section.
// Renders children only when data is available.

import type { ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { useAuth } from '@/auth/AuthProvider';
import { ErrorState } from '@/components/ErrorState';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ERROR_MESSAGES, type AppError } from '@/lib/errors';
import { colors, spacing } from '@/theme';

interface Props<T> {
  data: T | undefined;
  loading: boolean;
  error: AppError | null;
  onRetry: () => void;
  children: (data: T) => ReactNode;
}

export function ResourceState<T>({ data, loading, error, onRetry, children }: Props<T>) {
  const { signOut } = useAuth();

  if (error && data === undefined) {
    const copy = ERROR_MESSAGES[error.kind];
    return (
      <ErrorState title={copy.title} message={copy.message}>
        {error.kind === 'auth' ? (
          <PrimaryButton label="Sign in again" onPress={signOut} />
        ) : (
          <PrimaryButton label="Try again" onPress={onRetry} loading={loading} />
        )}
      </ErrorState>
    );
  }

  if (data === undefined) {
    return (
      <View style={styles.loading} accessibilityLabel="Loading">
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  return <>{children(data)}</>;
}

const styles = StyleSheet.create({
  loading: { paddingVertical: spacing.xl, alignItems: 'center' },
});
