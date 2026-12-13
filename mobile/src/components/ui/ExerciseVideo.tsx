// Exercise demonstration: the bundled video (expo-video, native controls,
// fullscreen where supported) or — when the exercise has no video or it
// cannot be played — the existing illustration, with no empty player space.
//
// Playback only ever starts from a user tap (native controls or Replay). The
// player never autoplays and has nothing to do with sessions: exercises are
// performed on the MIRA kiosk, not on the phone.

import Ionicons from '@expo/vector-icons/Ionicons';
import { useEvent, useEventListener } from 'expo';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useState } from 'react';
import { Image, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { getExerciseImage, getExerciseVideo, type ExerciseVideoAsset } from '@/constants/exerciseMedia';
import type { ExerciseRef } from '@/constants/exerciseCodes';
import { colors, radius, spacing, typography } from '@/theme';

import { ExerciseHero } from './ExerciseImage';

const MAX_VIDEO_HEIGHT = 440;
const SCREEN_PADDING = spacing.lg * 2; // ScreenContainer horizontal padding

export function ExerciseDemo({ code, name }: ExerciseRef) {
  const video = getExerciseVideo({ code, name });
  const [failed, setFailed] = useState(false);

  if (!video) return <ExerciseHero code={code} name={name} />;
  if (failed) {
    return (
      <View style={styles.fallback}>
        <ExerciseHero code={code} name={name} />
        <Text style={[typography.caption, styles.center]}>
          The demonstration video could not be played. Follow the picture and the instructions below.
        </Text>
      </View>
    );
  }
  // Keyed by file: a different exercise always gets a fresh player.
  return <DemoVideo key={video.file} video={video} code={code} name={name} onError={() => setFailed(true)} />;
}

interface DemoVideoProps extends ExerciseRef {
  video: ExerciseVideoAsset;
  onError: () => void;
}

function DemoVideo({ video, code, name, onError }: DemoVideoProps) {
  // Setup only configures the player; it deliberately does NOT call play().
  const player = useVideoPlayer(video.source, (instance) => {
    instance.loop = false;
  });
  const { status } = useEvent(player, 'statusChange', { status: player.status });
  const { isPlaying } = useEvent(player, 'playingChange', { isPlaying: player.playing });
  const [started, setStarted] = useState(false);
  const [ended, setEnded] = useState(false);
  const [firstFrame, setFirstFrame] = useState(false);

  useEventListener(player, 'statusChange', ({ status: next }) => {
    if (next === 'error') onError();
  });
  useEventListener(player, 'playingChange', ({ isPlaying: playing }) => {
    if (playing) {
      setStarted(true);
      setEnded(false);
    }
  });
  useEventListener(player, 'playToEnd', () => setEnded(true));

  // Frame sized to the clip's own shape (square or portrait), never stretched.
  const { width: windowWidth } = useWindowDimensions();
  const maxWidth = windowWidth - SCREEN_PADDING;
  const height = Math.min(maxWidth / video.aspectRatio, MAX_VIDEO_HEIGHT);
  const width = height * video.aspectRatio;
  const poster = getExerciseImage({ code, name });
  const label = name ? `Demonstration video: ${name}` : 'Exercise demonstration video';

  function replay() {
    player.currentTime = 0;
    setEnded(false);
    player.play();
  }

  return (
    <View style={styles.container}>
      <View style={[styles.frame, { width, height }]}>
        <VideoView
          player={player}
          style={StyleSheet.absoluteFill}
          nativeControls
          contentFit="contain"
          fullscreenOptions={{ enable: true }}
          allowsPictureInPicture={false}
          accessibilityLabel={label}
          onFirstFrameRender={() => setFirstFrame(true)}
        />
        {/* Illustration as placeholder until the first video frame is shown.
            pointerEvents none: taps still reach the native controls. */}
        {!firstFrame && poster ? (
          <View
            style={[StyleSheet.absoluteFill, styles.poster]}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <Image source={poster} style={styles.posterImage} resizeMode="contain" />
          </View>
        ) : null}
      </View>

      <View style={styles.controls}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Replay demonstration from the beginning"
          accessibilityState={{ disabled: !started }}
          disabled={!started}
          onPress={replay}
          hitSlop={8}
          style={({ pressed }) => [styles.replay, !started && styles.disabled, pressed && styles.pressed]}
        >
          <Ionicons name="refresh" size={18} color={colors.primary} />
          <Text style={styles.replayText}>{ended ? 'Watch again' : 'Replay'}</Text>
        </Pressable>
        <Text style={typography.caption} accessibilityLiveRegion="polite">
          {status === 'loading' ? 'Loading video…' : ended ? 'Demonstration finished' : isPlaying ? 'Playing' : ''}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { alignItems: 'center', gap: spacing.sm },
  frame: {
    borderRadius: radius.lg,
    overflow: 'hidden',
    backgroundColor: colors.white, // clips have white backgrounds
    borderWidth: 1,
    borderColor: colors.borderSoft,
  },
  poster: { backgroundColor: colors.white, pointerEvents: 'none' },
  posterImage: { width: '100%', height: '100%' },
  controls: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, alignSelf: 'stretch', justifyContent: 'center' },
  replay: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 44,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    backgroundColor: colors.primaryMuted,
  },
  replayText: { color: colors.primary, fontWeight: '600', fontSize: 15 },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.7 },
  fallback: { gap: spacing.sm },
  center: { textAlign: 'center' },
});
