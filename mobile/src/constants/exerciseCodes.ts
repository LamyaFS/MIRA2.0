// Pure exercise identification + media inventory (no React Native imports, so
// it is unit-tested with Node: node --test mobile/src/constants/exerciseCodes.test.ts).
// The actual bundled files are require()d in exerciseMedia.ts, which must stay
// in sync with EXERCISE_VIDEO_FILES (the test checks this).

export type ExerciseCode = 'E1' | 'E2' | 'E3' | 'E4' | 'E5';
export const EXERCISE_CODES: readonly ExerciseCode[] = ['E1', 'E2', 'E3', 'E4', 'E5'];

export interface ExerciseRef {
  code?: string | null;
  name?: string | null;
}

// Normalised exercise names (and known aliases) -> code. The illustration files
// use slightly different names than the database:
//   ex2.png "Side Bend"       = E2 "Lateral Trunk Tilt"
//   ex4.png "Pelvis Rotation" = E4 "Pelvic Rotation"
const CODE_BY_NAME: Record<string, ExerciseCode> = {
  'arm lift': 'E1',
  'lateral trunk tilt': 'E2',
  'side bend': 'E2',
  'trunk rotation': 'E3',
  'pelvic rotation': 'E4',
  'pelvis rotation': 'E4',
  squat: 'E5',
};

function normalizeName(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_-]+/g, ' ');
}

// Stable code first (E1–E5), then the normalised/aliased name; null if neither matches.
export function resolveExerciseCode({ code, name }: ExerciseRef): ExerciseCode | null {
  const normalizedCode = code?.trim().toUpperCase();
  if (normalizedCode && (EXERCISE_CODES as readonly string[]).includes(normalizedCode)) {
    return normalizedCode as ExerciseCode;
  }
  if (!name) return null;
  const key = normalizeName(name);
  // Own keys only: names like "constructor" must not match Object.prototype.
  return Object.prototype.hasOwnProperty.call(CODE_BY_NAME, key) ? (CODE_BY_NAME[key] ?? null) : null;
}

export interface ExerciseVideoInfo {
  file: string; // file name in assets/exercises/video/
  aspectRatio: number; // width / height of the clip (for correct framing)
}

// Demonstration videos bundled with the app. null = no video yet (the
// exercise shows its illustration and written instructions instead).
export const EXERCISE_VIDEO_FILES: Record<ExerciseCode, ExerciseVideoInfo | null> = {
  E1: { file: 'ex1.mp4', aspectRatio: 1 }, // Arm Lift, 768×768
  E2: { file: 'ex2.mp4', aspectRatio: 1 }, // Lateral Trunk Tilt, 768×768
  E3: { file: 'ex3.mp4', aspectRatio: 768 / 960 }, // Trunk Rotation, 768×960
  E4: null, // Pelvic Rotation: no video supplied yet
  E5: { file: 'ex5.mp4', aspectRatio: 768 / 960 }, // Squat, 768×960
};

export function exerciseVideoInfo(ref: ExerciseRef): ExerciseVideoInfo | null {
  const code = resolveExerciseCode(ref);
  return code ? EXERCISE_VIDEO_FILES[code] : null;
}
