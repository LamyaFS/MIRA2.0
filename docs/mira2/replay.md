# Replay of recorded Kinect data and the Kinect session recorder (testing)

Testing only. Real recorded Kinect data goes through MIRA2's live pipeline and real
models, with no camera. Every number shown comes from the real ST-GCN activity model
and the MIRA15 ensemble running on the replayed data. Nothing is predefined or
synthesised. Results are **tests**, never a patient's assessment.

## What there is

| Part | Where |
|---|---|
| KIMORE replay source `replay` | `pose-service/pose_service/replay.py`, `kimore.py` |
| Session recorder | `pose-service/pose_service/recorder.py` (hooks: `tracking.build_observation`, `SlotHub.update`) |
| Replay source `recording` (recorder files) | `replay.py` (`RecordingReplaySource`) |
| API | `GET` / `POST /v1/replay` (`api.py`; CONTRACT.md §2 "Replay") |
| Separation in the database | `supabase/migrations/20261216100000_mira2_test_modes.sql` |
| Dashboard | admin gear → **Testing: replay** (`ReplayPanel.tsx`), banner (`ReplayBanner.tsx`) |
| Apps | `mobile/src/lib/testSessions.ts`, therapist screens ("Test / experimental") |

## KIMORE replay (`[replay] kimore_root`)

* **Input.** Genuine KIMORE `JointPosition*.csv`: 25 Kinect v2 joints with a tracking
  state. These are Kinect SDK skeletons, not YOLO + depth. Reading and skeleton choice
  are the same as the model audit's (`tests/test_model_audit_kimore.py`).
* **Speed.** Real time. `TimeStamp*.csv` is used when it is readable. In the copy on
  this laptop those files contain only empty lines, so playback uses 30 frames/s, as
  the regression does.
* **Activity model and reps.** The 12 joints (`KEEP`) go where the Kinect adapter's
  joints go, as `{COCO: (x, -y, z)}` with Y down. This is exactly what the regression
  feeds, so the activity model's input matches the audit's 72/74 path; a test checks
  this. If `flip_x` is set, X is pre-flipped so the model still sees KIMORE's frame.
* **MIRA15.** Uses the release's own `rehab15.kinect.kinect_to_mira15` over the whole
  recording, the audit's path. There is no new mapping; a test compares the two.
* **Visibility.** Taken from the data. Tracking state 2 (tracked) counts as visible.
  State 1 (inferred) keeps the position but does not count as visible. Missing
  joints are absent.
* **Mirror check.** Set to `passed` on selection, because the Kinect SDK's orientation
  is known.
* **Group replay.** Up to 3 recordings are drawn side by side in a virtual 512×424
  image, used for staff confirmation and identity routing. Their 3-D joints are not
  moved.
* **Controls.** Play, pause (holds the last frame), restart, and loop (on by default).
  Without loop, the replay holds the last frame at the end.
* **No face.** Staff confirm the replayed person ("Staff: confirm").
* **KIMORE clinical TS.** Shown only in the staff panel, labelled "Evaluation
  reference only". It is never saved and never shown as a score.

## Kinect session recorder (`[recorder]`)

```ini
[recorder]
enabled = false            # true for physical Session B
# dir = C:\Projects\MIRA2\recordings   (default; git-ignored)
# segment_seconds = 300
```

When enabled, the recorder runs only while the camera is `kinect_v2`. It records the
**routed** people only: participants' slots, or slot A's primary person in a
single-person session. Bystanders are never recorded.

For each frame it stores:

* the time and the camera intrinsics;
* per person:
  * slot and track id;
  * the box;
  * the YOLO COCO-17 keypoints and their confidences;
  * the **depth samples** both lifts read: a 9×9 mm patch (radius ≥ `depth_patch_px`/2
    and ≥ MIRA15's `patch_radius`) around each keypoint pixel, rounded exactly as
    both lifts round it;
  * the adapter's 3-D joints (the ST-GCN input) and the visibility;
  * MIRA15's lifted joints.

The JSON sidecar holds:

* `settings`: `keypoint_conf`, `depth_patch_px`, depth limits, `swap_left_right`,
  `imgsz`, `person_conf`, `flip_x`;
* the MIRA15 `mirrored` flag;
* the mirror-check state;
* the model SHA-256 pins (activity, YOLO, MIRA15);
* the git commit;
* set start/stop markers (exercise code only).

**Never stored:** colour images, the depth image, face crops, face embeddings,
attempt keys or patient identifiers. The session key is kept only as a 12-character
one-way hash.

**Files.** `<dir>/<YYYYmmdd-HHMMSS>-<hash>.npz` (`np.savez_compressed`) plus `.json`.
A new file starts when the session changes, the camera switches, or after
`segment_seconds`. Files are written in the background; a failed write never stops
the camera.

**Replay source `recording`.** It rebuilds a sparse depth image from the stored
patches. It then runs the **full live path** again: `kinect_yolo.person_joints` with
the recorded settings, and `Mira15Scorer.lift` with the recorded `mirrored` flag,
restored when the replay ends.

**Round-trip test** (`tests/test_replay.py`): record → replay must give *identical*
joints, visibility and MIRA15 inputs. The test uses a synthetic Kinect-like frame for
plumbing only. Real recordings come from Session B.

## Separation from genuine assessments

* **Assessment modes.** `set_attempts.assessment_mode = 'replay'` for camera source
  `replay` / `recording`, which must be paired with it. `experimental_webcam` is
  reserved for the experimental webcam model and is webcam only. Live webcam scoring
  stays off until its results have been presented.
* **Test sessions.** `rehab_sessions.test_mode` / `test_label` are set on the first
  test attempt and never cleared. A session is either a test or genuine; the server
  refuses mixing with `test_mode_mismatch`.
* **Patients.** RLS hides test sets and bouts from patients. The patient history,
  progress and "completed sessions" counts exclude test sessions.
* **Therapists.** Therapist lists and summaries exclude test sessions. They appear
  under **Test / experimental**, labelled "Replay — recorded Kinect data
  (TESTING/E_ID1/Es1)".

## End-to-end check (laptop, 2026-12-16)

Setup:

* pose service on 8766, `kimore_root = …\KIMORE DATASET\TESTING`;
* dashboard on 5173, kiosk `mira2.kiosk@example.com`;
* local test patient C (E1 2×5, E3 2×5, individual session, linked by QR).

Results:

| Exercise | Recording | Reps (camera) | Recognition | MIRA15 TS per bout | Set |
|---|---|---|---|---|---|
| E1 Arm lift | TESTING/E_ID1/Es1 | 5 + 5 | E1, 0.99 / 0.977 | 48.6, 47.6 | verified ×2 |
| E3 Trunk rotation | TESTING/E_ID1/Es3 | 5 + 5 | E3, 1.00 / 1.00 | 46.9, 47.0 | verified ×2 |

Recognition is the set-verification confidence saved in `set_attempts`. During the
sets, the bout checks on the dashboard showed 95 % and 96 % for E1, and 100 % for E3.

The session completed. In the database:

* the session has `test_mode = replay`, `test_label = TESTING/E_ID1/Es1`;
* the 4 attempts have `assessment_mode = replay`, `camera_source = replay`;
* the 4 bouts are `accepted`.

As patient C, the REST API returned 0 sessions, 0 set attempts and 0 bouts. As the
therapist, it returned the session and the 4 replay attempts.

KIMORE's clinical TS for both recordings is 48.3. MIRA15 was trained on all KIMORE
participants, so the closeness is **in-sample, not accuracy**. This shows the wiring
works, not that the scores are valid on new people.
