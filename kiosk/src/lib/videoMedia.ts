// Pure exercise-media logic (no Vite or DOM imports, so it is unit-tested with
// Node: node --test kiosk/src/lib/videoMedia.test.ts).
//
// Videos are OPTIONAL, bundled files named by stable exercise code, either as
// "E1" or as "ex1" (the same convention as the illustrations, ex1.png = E1):
//   src/assets/exercises/video/E1.webm | ex1.webm   (VP9/Opus — preferred by Chromium)
//   src/assets/exercises/video/E1.mp4  | ex1.mp4    (H.264/AAC)
//   src/assets/exercises/video/E1.vtt  | ex1.vtt    (optional captions)
// exerciseMedia.ts discovers whichever files exist and passes them here.

export const EXERCISE_CODES = ['E1', 'E2', 'E3', 'E4', 'E5'] as const;
export type ExerciseCode = (typeof EXERCISE_CODES)[number];

export interface VideoSource {
  src: string;
  type: 'video/webm' | 'video/mp4';
}

export interface ExerciseVideo {
  sources: VideoSource[]; // in preference order (the browser plays the first it supports)
  captions: string | null;
}

export type DemoMedia =
  | { kind: 'video'; video: ExerciseVideo; poster: string | null }
  | { kind: 'image'; src: string }
  | { kind: 'none' };

const SOURCE_TYPES: Record<string, VideoSource['type']> = { webm: 'video/webm', mp4: 'video/mp4' };
const SOURCE_ORDER: VideoSource['type'][] = ['video/webm', 'video/mp4'];
// "E1.mp4" or "ex1.mp4" (case-insensitive); the digit is the exercise number.
const FILE_PATTERN = /(?:^|\/)(?:e|ex)([1-5])\.(webm|mp4|vtt)$/i;

function isAliasName(path: string): boolean {
  return /(?:^|\/)ex[1-5]\.[a-z0-9]+$/i.test(path);
}

export function normalizeCode(code: string): ExerciseCode | null {
  const upper = code.trim().toUpperCase();
  return (EXERCISE_CODES as readonly string[]).includes(upper) ? (upper as ExerciseCode) : null;
}

// modules: { "<path>/E1.mp4": "<bundled url>", ... } — any other file is ignored.
export function buildVideoIndex(modules: Record<string, string>): Partial<Record<ExerciseCode, ExerciseVideo>> {
  const found: Partial<Record<ExerciseCode, { sources: VideoSource[]; captions: string | null }>> = {};
  // Canonical "E1.*" names are processed first, so if both "E1.mp4" and
  // "ex1.mp4" exist the choice is deterministic (E1.mp4 wins).
  const entries = Object.entries(modules).sort(([a], [b]) => Number(isAliasName(a)) - Number(isAliasName(b)) || a.localeCompare(b));
  for (const [path, url] of entries) {
    const match = FILE_PATTERN.exec(path);
    if (!match || !url) continue;
    const code = normalizeCode(`E${match[1] ?? ''}`);
    const extension = (match[2] ?? '').toLowerCase();
    if (!code) continue;
    const entry = (found[code] ??= { sources: [], captions: null });
    if (extension === 'vtt') {
      entry.captions ??= url;
    } else {
      const type = SOURCE_TYPES[extension];
      if (type && !entry.sources.some((source) => source.type === type)) entry.sources.push({ src: url, type });
    }
  }

  const index: Partial<Record<ExerciseCode, ExerciseVideo>> = {};
  for (const code of EXERCISE_CODES) {
    const entry = found[code];
    if (!entry || entry.sources.length === 0) continue; // captions alone are not a video
    entry.sources.sort((a, b) => SOURCE_ORDER.indexOf(a.type) - SOURCE_ORDER.indexOf(b.type));
    index[code] = { sources: entry.sources, captions: entry.captions };
  }
  return index;
}

// Decides what the demonstration area shows: the video (image as poster),
// otherwise the image, otherwise nothing (written instructions only).
export function resolveDemoMedia(
  code: string,
  videos: Partial<Record<ExerciseCode, ExerciseVideo>>,
  imageFor: (code: string) => string | null,
): DemoMedia {
  const normalized = normalizeCode(code);
  const image = imageFor(code);
  const video = normalized ? videos[normalized] : undefined;
  if (video) return { kind: 'video', video, poster: image };
  if (image) return { kind: 'image', src: image };
  return { kind: 'none' };
}

// Splits the exercise's own database instructions into readable steps at
// sentence boundaries. Never adds, removes or rewrites words.
export function instructionSteps(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.!?])\s+(?=\S)/)
    .map((step) => step.trim())
    .filter((step) => step.length > 0);
}
