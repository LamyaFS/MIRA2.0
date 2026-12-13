// "Connect to MIRA": shows a short-lived 6-digit code for the patient's own
// pending session. The code lives ONLY in this screen's memory (never stored,
// logged or put in route params); leaving the screen discards it. While the
// code is shown, the session is polled so the screen confirms the connection.

import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { errorTextStyle } from '@/components/ErrorState';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { Card } from '@/components/ui/Card';
import { IconCircle } from '@/components/ui/IconCircle';
import { InfoNote } from '@/components/ui/InfoNote';
import { fetchSession } from '@/services/patient';
import { createSessionPairing } from '@/services/patientActions';
import { colors, radius, spacing, typography } from '@/theme';

const POLL_INTERVAL_MS = 4000;

function formatCode(code: string): string {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

function formatRemaining(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

export default function ConnectToMiraScreen() {
  const { sessionId } = useLocalSearchParams<{ sessionId?: string }>();
  const [code, setCode] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [connected, setConnected] = useState(false);
  const inFlight = useRef(false);
  const started = useRef(false);

  const generate = useCallback(async () => {
    if (inFlight.current || !sessionId) return;
    inFlight.current = true;
    setGenerating(true);
    setError(null);
    try {
      const result = await createSessionPairing({ sessionId });
      if (!result.ok) {
        setCode(null);
        setError(result.message);
        return;
      }
      setCode(result.data.code);
      setExpiresAt(Date.now() + result.data.expiresInSeconds * 1000);
    } finally {
      inFlight.current = false;
      setGenerating(false);
    }
  }, [sessionId]);

  // Generate once when the screen opens.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void generate();
  }, [generate]);

  // Countdown.
  useEffect(() => {
    if (!code) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [code]);

  // While a code is shown, watch for the kiosk connecting the session.
  useEffect(() => {
    if (!code || !sessionId || connected) return;
    const timer = setInterval(() => {
      fetchSession(sessionId)
        .then((session) => {
          if (session?.status === 'active') {
            setConnected(true);
            setCode(null); // the code is spent; discard it
          }
        })
        .catch(() => undefined); // transient errors: keep polling
    }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [code, sessionId, connected]);

  // Discard the code when leaving the screen.
  useEffect(() => () => setCode(null), []);

  const remaining = expiresAt ? Math.max(0, Math.ceil((expiresAt - now) / 1000)) : 0;
  const expired = code !== null && remaining === 0;

  if (connected) {
    return (
      <ScreenContainer edges={['bottom']} centered>
        <View style={styles.center}>
          <IconCircle name="checkmark-circle-outline" size={88} color={colors.success} background={colors.successMuted} />
          <Text style={typography.heading}>Connected to MIRA</Text>
          <Text style={[typography.body, styles.centerText]}>
            Your session is now active on the MIRA screen. Follow the guidance there.
          </Text>
        </View>
        {sessionId ? (
          <PrimaryButton
            label="View Session"
            onPress={() => router.replace({ pathname: '/patient/sessions/[sessionId]', params: { sessionId } })}
          />
        ) : null}
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer edges={['bottom']}>
      <View style={styles.center}>
        <IconCircle name="link-outline" size={72} />
        <Text style={typography.heading}>Connect to MIRA</Text>
        <Text style={[typography.body, styles.centerText]}>Enter this code on the MIRA screen:</Text>
      </View>

      <Card tone="soft">
        <View style={styles.codeBox} accessible accessibilityLabel={code ? `Pairing code ${code.split('').join(' ')}` : 'No code'}>
          <Text style={[styles.code, (expired || !code) && styles.codeMuted]}>{code ? formatCode(code) : '— — —'}</Text>
        </View>
        <Text style={[typography.caption, styles.centerText]}>
          {code
            ? expired
              ? 'This code has expired. Generate a new one.'
              : `Expires in ${formatRemaining(remaining)}`
            : generating
              ? 'Generating code…'
              : ' '}
        </Text>
      </Card>

      {error ? <Text style={errorTextStyle}>{error}</Text> : null}

      <PrimaryButton
        label="Generate New Code"
        variant={expired || !code ? 'primary' : 'secondary'}
        onPress={generate}
        loading={generating}
      />
      <InfoNote message="Keep this screen open while connecting to MIRA. Generating a new code stops the previous one from working." />
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', gap: spacing.sm },
  centerText: { textAlign: 'center' },
  codeBox: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    paddingVertical: spacing.lg,
    alignItems: 'center',
  },
  code: { fontSize: 44, fontWeight: '700', letterSpacing: 6, color: colors.primary, fontVariant: ['tabular-nums'] },
  codeMuted: { color: colors.textSubtle },
});
