// Therapist home: open staff alerts raised by a MIRA robot (pain, dizziness, ...).
// Polls every 15 s and on focus; "Checked" acknowledges. Renders nothing when there
// are no open alerts (or they cannot be loaded: the rest of Home still works).

import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { PrimaryButton } from '@/components/PrimaryButton';
import { Card } from '@/components/ui/Card';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';
import { STAFF_ALERT_POLL_MS, staffAlertPatients, staffAlertSubtitle, staffAlertTitle, type StaffAlert } from '@/lib/staffAlerts';
import { acknowledgeStaffAlert, fetchMyStaffAlerts } from '@/services/staffAlerts';
import { colors, spacing, typography } from '@/theme';

export function StaffAlertsCard() {
  const [alerts, setAlerts] = useState<StaffAlert[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setAlerts(await fetchMyStaffAlerts());
    } catch {
      // keep the last list; the next poll retries
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), STAFF_ALERT_POLL_MS);
    return () => clearInterval(timer);
  }, [load]);
  useRefreshOnFocus(load);

  if (alerts.length === 0) return null;

  const acknowledge = async (id: string) => {
    setBusy(id);
    try {
      await acknowledgeStaffAlert(id);
      setAlerts((list) => list.filter((a) => a.id !== id));
    } catch {
      // stays in the list; the therapist can try again
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card style={styles.card} accessibilityLabel="Staff alerts">
      <Text style={[typography.subheading, styles.heading]} accessibilityRole="header">
        Staff alert{alerts.length > 1 ? 's' : ''}
      </Text>
      {alerts.map((alert) => (
        <View key={alert.id} style={styles.row}>
          <View style={styles.flex}>
            <Text style={typography.body}>{staffAlertTitle(alert)}</Text>
            {staffAlertPatients(alert) ? <Text style={typography.caption}>{staffAlertPatients(alert)}</Text> : null}
            <Text style={typography.caption}>{staffAlertSubtitle(alert)}</Text>
          </View>
          <View style={styles.button}>
            <PrimaryButton label="Checked" variant="danger" loading={busy === alert.id} onPress={() => void acknowledge(alert.id)} />
          </View>
        </View>
      ))}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.dangerMuted, borderColor: colors.danger },
  heading: { color: colors.danger },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  flex: { flex: 1 },
  button: { width: 120 },
});
