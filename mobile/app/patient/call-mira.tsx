// "Call MIRA" (MIRA 2.0 Navigation mode, navigation-request call / cancel).
// The patient chooses or types where they are; MIRA is asked to come there.
// DEMONSTRATION ONLY: MIRA's movement is simulated. An open call is loaded
// when the screen opens and can be refreshed (own navigation_requests rows, RLS).

import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { AppTextInput } from '@/components/AppTextInput';
import { errorTextStyle } from '@/components/ErrorState';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { FilterChips } from '@/components/ui/FilterChips';
import { IconCircle } from '@/components/ui/IconCircle';
import {
  LOCATION_MAX,
  LOCATION_SUGGESTIONS,
  NAVIGATION_STATUS_LABELS,
  SIMULATED_LABEL,
  validateLocation,
  type NavigationRequest,
} from '@/lib/navigation';
import { callMira, cancelMiraCall, fetchMyOpenMiraCall } from '@/services/navigation';
import { colors, radius, spacing, typography } from '@/theme';

export default function CallMiraScreen() {
  const [location, setLocation] = useState('');
  const [request, setRequest] = useState<NavigationRequest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'call' | 'cancel' | 'refresh' | null>(null);
  const inFlight = useRef(false);

  // Show a call that is still open (for example after leaving this screen).
  useEffect(() => {
    let active = true;
    fetchMyOpenMiraCall()
      .then((open) => {
        if (active && open) setRequest(open);
      })
      .catch(() => undefined); // optional: the form is shown instead
    return () => {
      active = false;
    };
  }, []);

  async function refreshStatus() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy('refresh');
    setError(null);
    try {
      const open = await fetchMyOpenMiraCall();
      // Not open any more: it was completed or cancelled (for example at MIRA).
      setRequest((current) => open ?? (current ? { ...current, status: 'completed' } : null));
    } catch {
      setError('Could not refresh the status. Please try again.');
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  async function run(kind: 'call' | 'cancel') {
    if (inFlight.current) return;
    if (kind === 'call') {
      const problem = validateLocation(location);
      if (problem) return setError(problem);
    }
    inFlight.current = true;
    setBusy(kind);
    setError(null);
    try {
      if (kind === 'call') {
        const result = await callMira(location);
        if (!result.ok) return setError(result.message);
        setRequest(result.data);
      } else {
        const result = await cancelMiraCall();
        if (!result.ok) return setError(result.message);
        setRequest((current) => (current ? { ...current, status: 'cancelled' } : current));
      }
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  const open = request && (request.status === 'requested' || request.status === 'simulated_arrived');

  return (
    <ScreenContainer edges={['bottom']}>
      <View style={styles.banner} accessibilityRole="text">
        <Text style={styles.bannerText}>{SIMULATED_LABEL}</Text>
      </View>

      {request ? (
        <Card>
          <IconCircle name="navigate-outline" />
          <View style={styles.row}>
            <Text style={[typography.heading, styles.flex]}>{NAVIGATION_STATUS_LABELS[request.status]}</Text>
            {request.simulated ? <Badge label="Simulated" tone="warning" /> : null}
          </View>
          <Text style={typography.caption}>Location: {request.locationLabel}</Text>
          {open ? (
            <>
              <PrimaryButton label="Refresh status" variant="secondary" loading={busy === 'refresh'} onPress={() => void refreshStatus()} />
              <PrimaryButton label="Cancel call" variant="danger" loading={busy === 'cancel'} onPress={() => void run('cancel')} />
            </>
          ) : (
            <PrimaryButton label="Call again" variant="secondary" onPress={() => setRequest(null)} />
          )}
        </Card>
      ) : (
        <>
          <Text style={typography.label}>Where are you?</Text>
          <FilterChips
            options={LOCATION_SUGGESTIONS.map((label) => ({ value: label, label }))}
            value={location}
            onChange={setLocation}
          />
          <AppTextInput
            label="Or type your location"
            value={location}
            onChangeText={setLocation}
            maxLength={LOCATION_MAX}
            editable={busy === null}
          />
          <PrimaryButton label="Call MIRA" loading={busy === 'call'} onPress={() => void run('call')} />
        </>
      )}
      {error ? <Text style={errorTextStyle}>{error}</Text> : null}
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  banner: { backgroundColor: colors.warningMuted, borderRadius: radius.md, padding: spacing.md },
  bannerText: { color: colors.warning, fontWeight: '600', textAlign: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  flex: { flex: 1 },
});
