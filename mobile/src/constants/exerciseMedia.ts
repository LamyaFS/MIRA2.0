// Central mapping from exercise -> bundled media (illustrations and
// demonstration videos). This is the ONLY place that require()s exercise
// media; React Native needs static require() calls, so every file is listed.
//
// Exercises are identified by their stable `code` (E1–E5), with the
// normalised/aliased name as a fallback (see exerciseCodes.ts).

import type { ImageSourcePropType } from 'react-native';

import {
  exerciseVideoInfo,
  resolveExerciseCode,
  type ExerciseCode,
  type ExerciseRef,
  type ExerciseVideoInfo,
} from './exerciseCodes';

export type { ExerciseRef } from './exerciseCodes';

const IMAGES_BY_CODE: Record<ExerciseCode, ImageSourcePropType> = {
  E1: require('../../assets/exercises/ex1.png'), // Arm Lift
  E2: require('../../assets/exercises/ex2.png'), // Lateral Trunk Tilt (side bend)
  E3: require('../../assets/exercises/ex3.png'), // Trunk Rotation
  E4: require('../../assets/exercises/ex4.png'), // Pelvic Rotation
  E5: require('../../assets/exercises/ex5.png'), // Squat
};

// Must match EXERCISE_VIDEO_FILES in exerciseCodes.ts (checked by its tests).
// E4 has no video yet.
const VIDEO_ASSETS: Partial<Record<ExerciseCode, number>> = {
  E1: require('../../assets/exercises/video/ex1.mp4'), // Arm Lift
  E2: require('../../assets/exercises/video/ex2.mp4'), // Lateral Trunk Tilt
  E3: require('../../assets/exercises/video/ex3.mp4'), // Trunk Rotation
  E5: require('../../assets/exercises/video/ex5.mp4'), // Squat
};

// Returns the bundled illustration for an exercise, or null if none matches
// (callers then fall back to the icon placeholder).
export function getExerciseImage(ref: ExerciseRef): ImageSourcePropType | null {
  const code = resolveExerciseCode(ref);
  return code ? IMAGES_BY_CODE[code] : null;
}

export interface ExerciseVideoAsset extends ExerciseVideoInfo {
  source: number; // bundled asset module id (expo-video accepts it directly)
}

// Returns the bundled demonstration video, or null when the exercise has none
// (callers then show the illustration and written instructions instead).
export function getExerciseVideo(ref: ExerciseRef): ExerciseVideoAsset | null {
  const code = resolveExerciseCode(ref);
  const info = exerciseVideoInfo(ref);
  const source = code ? VIDEO_ASSETS[code] : undefined;
  return info && source !== undefined ? { ...info, source } : null;
}
