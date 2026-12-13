// Connect a MIRA robot: scan the QR code on the robot's screen, confirm
// "Link to MIRA?" (or "Move MIRA to this robot?"), and the robot is linked to
// this account until someone unlinks it. Not part of the session flow.
//
// * The camera runs only while scanning (one preview at a time, per Expo docs).
// * Only MIRA link codes are accepted; anything else never reaches the server.
// * The scanned code is kept in memory only until it is used or dropped.
//
// MIRA 2.0: the same scanner also accepts MIRA's shared lobby code
// (MIRA-LOBBY:...). It asks the server what this patient can join there
// (robot-lobby preview), shows one clearly named button per option (own
// session, or a specific group), and joins only the one tapped. Opened from a
// group's "Join at MIRA", that group is listed first. The robot link flow is unchanged.

import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';

import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { Card } from '@/components/ui/Card';
import { IconCircle } from '@/components/ui/IconCircle';
import { InfoNote } from '@/components/ui/InfoNote';
import { joinedMessage, lobbyChoices, NOTHING_TO_JOIN, type LobbyChoice } from '@/lib/lobby';
import { claimRobotLink, previewRobotLink } from '@/services/robotLink';
import { scannedCodeKind } from '@/services/robotLinkResponse';
import { joinLobby, previewLobby } from '@/services/robotLobby';
import { colors, radius, spacing, typography } from '@/theme';

type Phase =
  | { kind: 'scanning' }
  | { kind: 'checking' }
  | { kind: 'confirm'; qr: string; moving: boolean }
  | { kind: 'linking' }
  | { kind: 'linked' }
  | { kind: 'problem'; message: string }
  // MIRA 2.0 shared lobby
  | { kind: 'lobby-choose'; qr: string; choices: LobbyChoice[] }
  | { kind: 'joining' }
  | { kind: 'joined'; message: string };

const NOT_MIRA = 'This is not a MIRA code. Scan the QR code shown on your MIRA robot.';

export default function LinkRobotScreen() {
  const { groupId } = useLocalSearchParams<{ groupId?: string }>(); // "Join at MIRA" on a group
  const [permission, requestPermission] = useCameraPermissions();
  const [phase, setPhase] = useState<Phase>({ kind: 'scanning' });
  const handled = useRef(false); // ignore repeated callbacks for the same scan

  const onScanned = useCallback(async ({ data }: BarcodeScanningResult) => {
    if (handled.current) return;
    handled.current = true;
    const kind = scannedCodeKind(data);
    if (kind === null) {
      setPhase({ kind: 'problem', message: NOT_MIRA });
      return;
    }
    setPhase({ kind: 'checking' });
    if (kind === 'lobby') {
      const options = await previewLobby(data);
      if (!options.ok) {
        setPhase({ kind: 'problem', message: options.message });
        return;
      }
      const choices = lobbyChoices(options.data, groupId);
      setPhase(choices.length === 0 ? { kind: 'problem', message: NOTHING_TO_JOIN } : { kind: 'lobby-choose', qr: data, choices });
      return;
    }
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
  }, [groupId]);

  async function join(qr: string, choice: LobbyChoice) {
    setPhase({ kind: 'joining' });
    const result = await joinLobby(qr, choice);
    setPhase(result.ok ? { kind: 'joined', message: joinedMessage(result.data) } : { kind: 'problem', message: result.message });
  }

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
          <Text style={styles.hintText}>
            {groupId ? "Point the camera at the QR code on MIRA's screen to join." : 'Point the camera at the QR code on your MIRA robot.'}
          </Text>
        </View>
      </View>
    );
  }

  return (
    <ScreenContainer>
      {phase.kind === 'checking' || phase.kind === 'linking' || phase.kind === 'joining' ? (
        <Card>
          <Text style={typography.heading}>
            {phase.kind === 'checking' ? 'Checking the code…' : phase.kind === 'joining' ? 'Joining…' : 'Linking MIRA…'}
          </Text>
        </Card>
      ) : null}

      {phase.kind === 'lobby-choose' ? (
        <Card>
          <IconCircle name="people-outline" />
          <Text style={typography.heading}>What would you like to join?</Text>
          <Text style={typography.caption}>Choose one. You join only what you tap.</Text>
          {phase.choices.map((choice) => (
            <PrimaryButton
              key={choice.key}
              label={choice.label}
              // Highlighted only when it is the sole option or the group the patient came from.
              variant={phase.choices.length === 1 || (choice.kind === 'group' && choice.groupSessionId === groupId) ? 'primary' : 'secondary'}
              onPress={() => void join(phase.qr, choice)}
            />
          ))}
          <PrimaryButton label="Cancel" variant="secondary" onPress={() => router.back()} />
        </Card>
      ) : null}

      {phase.kind === 'joined' ? (
        <Card>
          <IconCircle name="checkmark-circle-outline" color={colors.success} background={colors.successMuted} />
          <Text style={typography.heading}>{phase.message}</Text>
          <Text style={typography.caption}>Stay near MIRA. Your exercises start on MIRA's screen.</Text>
          <PrimaryButton label="Done" onPress={() => router.back()} />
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
