# Exercise demonstration videos (kiosk)

Put each exercise's demonstration video in this folder, named by its stable
exercise code — either `E1.mp4` or `ex1.mp4` (the same convention as the
illustrations, `ex1.png` = E1). If both exist, `E1.*` is used. Only files that
exist are bundled; an exercise without a video shows its illustration and
written steps instead.

| Exercise | Required (one of) | Optional |
| --- | --- | --- |
| E1 Arm Lift | `E1.mp4` and/or `E1.webm` | `E1.vtt` (captions) |
| E2 Lateral Trunk Tilt | `E2.mp4` and/or `E2.webm` | `E2.vtt` |
| E3 Trunk Rotation | `E3.mp4` and/or `E3.webm` | `E3.vtt` |
| E4 Pelvic Rotation | `E4.mp4` and/or `E4.webm` | `E4.vtt` |
| E5 Squat | `E5.mp4` and/or `E5.webm` | `E5.vtt` |

Recommended encoding: 720p, 20–40 s, under ~4 MB each.

- `.mp4`: H.264 video + AAC audio (plays in Chrome, Edge, Safari).
- `.webm`: VP9 video + Opus audio. Provide this too if the kiosk browser is
  plain Chromium on Linux (Jetson), which often lacks H.264. When both exist,
  WebM is offered first.
- `.vtt`: WebVTT captions, if the video has narration.

Use only clinically approved videos you are allowed to distribute. Rebuild or
restart `npm run dev` after adding files.
