// Patient Home status card for the MIRA robot link. Always shown:
//   Not connected -> "MIRA: Not connected" + Scan QR to connect
//   Connected     -> "MIRA: Connected" + Unlink (behind a confirmation)
// The server is the authority: unlinking is refused while a session runs.

import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useRef, useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';

import { PrimaryButton } from '@/components/PrimaryButton';
import { Card } from '@/components/ui/Card';
import { IconCircle } from '@/components/ui/IconCircle';
import type { AsyncResource } from '@/hooks/useAsyncResource';
import { unlinkRobot } from '@/services/robotLink';
import type { RobotLink } from '@/services/robotLinkResponse';
import { colors, spacing, typography } from '@/theme';

interface Props {
  link: AsyncResource<RobotLink>;
}

export function RobotLinkCard({ link }: Props) {
  const [unlinking, setUnlinking] = useState(false);
  const inFlight = useRef(false);

  async function unlink() {
    if (inFlight.current) return; // prevents double submission
    inFlight.current = true;
    setUnlinking(true);
    try {
      const result = await unlinkRobot();
      if (!result.ok) {
        Alert.alert('MIRA was not unlinked', result.message);
        return;
      }
      await link.refresh();
    } finally {
      inFlight.current = false;
      setUnlinking(false);
    }
  }

  function confirmUnlink() {
    Alert.alert(
      'Unlink MIRA?',
      'Your MIRA robot will no longer be connected to your account. You can connect it again by scanning the QR code on its screen.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Unlink', style: 'destructive', onPress: () => void unlink() },
      ],
    );
  }

  const linked = link.data?.linked === true;
  const unknown = link.data === null; // first load, or it could not be read

  return (
    <Card tone="soft" accessibilityLabel={linked ? 'MIRA: Connected' : 'MIRA: Not connected'}>
      <View style={styles.row}>
        <IconCircle
          name={linked ? 'checkmark-circle-outline' : 'link-outline'}
          color={linked ? colors.success : colors.primary}
          background={linked ? colors.successMuted : colors.primaryMuted}
        />
        <View style={styles.text}>
          <View style={styles.statusLine}>
            <Text style={typography.heading}>{linked ? 'MIRA: Connected' : unknown && link.loading ? 'MIRA' : 'MIRA: Not connected'}</Text>
            {linked ? <Ionicons name="ellipse" size={10} color={colors.success} accessibilityElementsHidden /> : null}
          </View>
          <Text style={typography.caption}>
            {linked
              ? 'Your robot is ready for your sessions.'
              : link.error
                ? 'Could not check your MIRA connection. Pull down to try again.'
                : 'Scan the QR code on your MIRA robot to connect it once.'}
          </Text>
        </View>
      </View>
      {linked ? (
        <PrimaryButton label="Unlink" variant="secondary" onPress={confirmUnlink} loading={unlinking} />
      ) : (
        <PrimaryButton
          label="Scan QR to connect"
          onPress={() => router.push('/patient/link-robot')}
          disabled={unknown && link.loading}
        />
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginBottom: spacing.sm },
  text: { flex: 1, gap: 2 },
  statusLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
});
