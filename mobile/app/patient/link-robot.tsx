// Connect a MIRA robot: scan the QR code on the robot's screen, confirm
// "Link to MIRA?" (or "Move MIRA to this robot?"), and the robot is linked to
// this account until someone unlinks it. Not part of the session flow.
//
// * The camera runs only while scanning (one preview at a time, per Expo docs).
// * Only MIRA link codes are accepted; anything else never reaches the server.
// * The scanned code is kept in memory only until it is used or dropped.

import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { router } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';

import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { Card } from '@/components/ui/Card';
import { IconCircle } from '@/components/ui/IconCircle';
import { InfoNote } from '@/components/ui/InfoNote';
import { claimRobotLink, previewRobotLink } from '@/services/robotLink';
import { isMiraLinkQr } from '@/services/robotLinkResponse';
import { colors, radius, spacing, typography } from '@/theme';

type Phase =
  | { kind: 'scanning' }
  | { kind: 'checking' }
  | { kind: 'confirm'; qr: string; moving: boolean }
  | { kind: 'linking' }
  | { kind: 'linked' }
  | { kind: 'problem'; message: string };

const NOT_MIRA = 'This is not a MIRA code. Scan the QR code shown on your MIRA robot.';

export default function LinkRobotScreen() {
  const [permission, requestPermission] = useCameraPermissions();
  const [phase, setPhase] = useState<Phase>({ kind: 'scanning' });
  const handled = useRef(false); // ignore repeated callbacks for the same scan

  const onScanned = useCallback(async ({ data }: BarcodeScanningResult) => {
    if (handled.current) return;
    handled.current = true;
    if (!isMiraLinkQr(data)) {
      setPhase({ kind: 'problem', message: NOT_MIRA });
      return;
    }
    setPhase({ kind: 'checking' });
    const preview = await previewRobotLink(data);
    if (!preview.ok) {
      setPhase({ kind: 'problem', message: preview.message });
      return;
    }
    if (preview.data.alreadyLinked) {
      setPhase({ kind: 'linked' });
      return;
    }
    setPhase({ kind: 'confirm', qr: data, moving: preview.data.moving });
  }, []);

  async function link(qr: string, moving: boolean) {
    setPhase({ kind: 'linking' });
    const result = await claimRobotLink(qr, moving);
    setPhase(result.ok ? { kind: 'linked' } : { kind: 'problem', message: result.message });
  }

  function scanAgain() {
    handled.current = false;
    setPhase({ kind: 'scanning' });
  }

  if (!permission) {
    return <ScreenContainer><Text style={typography.caption}>Checking camera access…</Text></ScreenContainer>;
  }

  if (!permission.granted) {
    return (
      <ScreenContainer>
        <Card>
          <IconCircle name="camera-outline" />
          <Text style={typography.heading}>Camera access needed</Text>
          <Text style={typography.caption}>
            MIRA uses the camera only to scan the QR code on your robot. Nothing is recorded or saved.
          </Text>
          {permission.canAskAgain ? (
            <PrimaryButton label="Allow camera" onPress={() => void requestPermission()} />
          ) : (
            <PrimaryButton label="Open Settings" onPress={() => void Linking.openSettings()} />
          )}
        </Card>
      </ScreenContainer>
    );
  }

  if (phase.kind === 'scanning') {
    return (
      <View style={styles.scanner}>
        <CameraView
          style={StyleSheet.absoluteFill}
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={(result) => void onScanned(result)}
        />
        <View style={styles.hint}>
          <Text style={styles.hintText}>Point the camera at the QR code on your MIRA robot.</Text>
        </View>
      </View>
    );
  }

  return (
    <ScreenContainer>
      {phase.kind === 'checking' || phase.kind === 'linking' ? (
        <Card>
          <Text style={typography.heading}>{phase.kind === 'checking' ? 'Checking the code…' : 'Linking MIRA…'}</Text>
        </Card>
      ) : null}

      {phase.kind === 'confirm' ? (
        <Card>
          <IconCircle name="link-outline" />
          <Text style={typography.heading}>{phase.moving ? 'Move MIRA to this robot?' : 'Link to MIRA?'}</Text>
          <Text style={typography.caption}>
            {phase.moving
              ? 'You are already connected to another MIRA robot. Moving connects this robot instead and disconnects the other one.'
              : 'This robot will be connected to your account for your sessions until it is unlinked.'}
          </Text>
          <PrimaryButton label={phase.moving ? 'Move MIRA' : 'Link'} onPress={() => void link(phase.qr, phase.moving)} />
          <PrimaryButton label="Cancel" variant="secondary" onPress={() => router.back()} />
        </Card>
      ) : null}

      {phase.kind === 'linked' ? (
        <Card>
          <IconCircle name="checkmark-circle-outline" color={colors.success} background={colors.successMuted} />
          <Text style={typography.heading}>MIRA: Connected</Text>
          <Text style={typography.caption}>Your MIRA robot is now connected. Start your sessions from MIRA or from this app.</Text>
          <PrimaryButton label="Done" onPress={() => router.back()} />
        </Card>
      ) : null}

      {phase.kind === 'problem' ? (
        <View style={styles.problem}>
          <InfoNote message={phase.message} />
          <PrimaryButton label="Scan again" onPress={scanAgain} />
          <PrimaryButton label="Cancel" variant="secondary" onPress={() => router.back()} />
        </View>
      ) : null}
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  scanner: { flex: 1, backgroundColor: '#000000' },
  hint: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
    bottom: spacing.xl,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
  },
  hintText: { color: colors.white, fontSize: 16, textAlign: 'center' },
  problem: { gap: spacing.sm },
});
