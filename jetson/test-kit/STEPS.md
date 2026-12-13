# MIRA Jetson live test — 2026-11-16

Camera repetition counting **and bouts** on the Jetson: Kinect v2 + YOLO + pose
service + kiosk in Chromium, linked from your phone by QR.

**Bouts:** every 5 counted repetitions of a set are one bout. After each bout the
robot checks the exercise (another exercise: a calm warning, not scored) and
otherwise scores it (AI estimate). If nothing is counted for 12 s while you move,
the **stall check** looks at those 12 s. At most one warning per 20 s.

Two sessions:
- **Session 1 (steps 9–12):** the wrong-exercise checks, ended with End Session.
- **Session 2 (step 13):** the labelled repetition test and the bout test, finished normally.

**Nothing is installed permanently.**
- The code comes from GitHub into `~/mira` (step 0b).
- The kiosk builds and this list come from the kit in `~/mira-kit`.
- The scoring models go in `/opt/mira/models/scoring` (step 2b).
- Everything stops with Ctrl+C. To undo it all, see **Cleanup** at the end.

**What's in the kit**

| File | What it is |
|---|---|
| `kiosk-dist/` | Kiosk production build (`release/presentation`, the commit in the kit's `RELEASE.txt`): hosted Supabase, **camera repetition counting ON**, spoken count OFF, **bouts ON** (exercise check + AI estimate per 5 repetitions, stall check after 12 s, movement gate 0.15), the older 4 s reminder **OFF**, feed `127.0.0.1:8766`, **debug overlay ON** |
| `kiosk-dist-spoken/` | The same build with the **spoken count ON** ("one, two, three…") |
| `RELEASE.txt` | The commit the kiosk builds came from. The code you clone in step 0b must be the same commit. |
| *(not in the kit)* | **The code** (pose service, network agent): cloned from GitHub in step 0b. **The scoring models:** copied in step 2b. |
| `config.ini.template` | Service config with `<...>` to fill in from the checks |
| `jetson-checks.sh` | Read-only check block |
| `SHA256SUMS` | Checksums for every kit file |

The overlay (bottom right of the live exercise screen) shows:
- **Repetitions:** the live signal, both thresholds, the phase, the service counter,
  **"this set +N"** (the camera count for this set, not capped at the prescription),
  the source and the **motion**;
- **Last bout · set S bout B · AI estimate:** PO / CF / TS or why it wasn't scored,
  then **Check** (`match` / `different_exercise` / `uncertain`, the exercise the model
  saw and its confidence) and the bout's length. It appears a few seconds after
  every 5th counted repetition;
- **Stall check (12 s):** the result of the last stall check, if one ran.

With the 4 s reminder off, the overlay no longer shows the live window labels and
probabilities; the check results above replace them.

**Rest timer: off in this test.** Hosted Supabase now has rest times (rollout of
2026-12-02), but step 8b keeps rest at 0 s, so after each Complete Set MIRA just says
"Next set." and the "paused during rest" behaviour isn't exercised.

**Bouts are saved on hosted Supabase.** Since the rollout, each bout is stored in
`bout_scores` (it can't be edited or deleted afterwards) and shows in the therapist
app under the session's details, labelled "AI estimate". Read the bouts from the
overlay during the test; the therapist app shows the same results afterwards.

It's for testing only. Never use this build with patients.

---

## 0. Copy the kit

**Laptop PowerShell** (`~/mira-kit` must not exist yet, or scp puts the folder inside it):
```
scp -r C:\Projects\MIRA-backups\jetson-kit-2026-11-16 <user>@<jetson-ip>:~/mira-kit
```

**If scp fails, use a USB stick** (exFAT is fine):
1. Copy the folder `jetson-kit-2026-11-16` onto the stick.
2. Plug it into the Jetson, then on the Jetson:
   ```
   cp -r /media/$USER/<stick-name>/jetson-kit-2026-11-16 ~/mira-kit
   ```

**Then verify, on the Jetson:**
```
cd ~/mira-kit && sha256sum -c --quiet SHA256SUMS && echo KIT OK && cat RELEASE.txt
```
**Expect:** `KIT OK`, then `release/presentation <commit>`: the commit in the kit's `RELEASE.txt`. If a file fails the check, copy it again.

## 0b. Get the code from GitHub (read-only deploy key)

This is a key that belongs only to this Jetson. It can only **read** this one
repository, and you can delete it on GitHub at any time.

1. **Jetson: make the key** (no passphrase, so updates can run unattended):
   ```
   ssh-keygen -t ed25519 -f ~/.ssh/mira_deploy -N "" -C "mira-jetson-deploy"
   cat ~/.ssh/mira_deploy.pub
   ```
   Copy the line it prints (starts with `ssh-ed25519`).
2. **GitHub, in the browser:** `LamyaFS/MIRA-Capstone` → **Settings → Deploy keys →
   Add deploy key**.
   - Title: `MIRA Jetson (read-only)`. Paste the line.
   - **Leave "Allow write access" unticked.** Save.
3. **Jetson: use that key for GitHub.** Add these lines to `~/.ssh/config`
   (create the file if needed, e.g. `nano ~/.ssh/config`):
   ```
   Host github-mira
     HostName github.com
     User git
     IdentityFile ~/.ssh/mira_deploy
     IdentitiesOnly yes
   ```
4. **Jetson: trust GitHub's host key, after checking it:**
   ```
   ssh-keyscan -t ed25519 github.com >> ~/.ssh/known_hosts
   ssh-keygen -lf ~/.ssh/known_hosts | grep -i github
   ```
   Compare the `SHA256:…` fingerprint with the ED25519 one on GitHub's page
   **"GitHub's SSH key fingerprints"** (docs.github.com). **Only continue if they match.**
5. **Jetson: test.**
   ```
   ssh -T github-mira
   ```
   **Expect:** `Hi LamyaFS/MIRA-Capstone! You've successfully authenticated, but GitHub does not provide shell access.`
6. **Jetson: clone only the release branch, and check it matches the kit.**
   ```
   git clone --branch release/presentation --single-branch git@github-mira:LamyaFS/MIRA-Capstone.git ~/mira
   git -C ~/mira log -1 --oneline
   ```
   **Expect:** the commit in the kit's `RELEASE.txt` (compare the first 7 characters).
   **It must match `RELEASE.txt`.** If not, stop: the kiosk build and the code would differ.

**If the repository is public,** steps 1–5 aren't needed:
`git clone --branch release/presentation --single-branch https://github.com/LamyaFS/MIRA-Capstone.git ~/mira`,
then run the step 6 check.

| Problem | What to do |
|---|---|
| `Permission denied (publickey)` | The key isn't added on GitHub, or `~/.ssh/config` has a typo. Check `ssh -vT github-mira`. |
| `Host key verification failed` | Step 4 wasn't done. |
| A different commit | Check out the commit in the kit's `RELEASE.txt`: `git -C ~/mira fetch && git -C ~/mira checkout "$(cut -d' ' -f2 ~/mira-kit/RELEASE.txt)"`, or ask me for a kit that matches. |

## 1. Check block (Jetson, read-only)

```
bash ~/mira-kit/jetson-checks.sh 2>&1 | tee ~/mira-kit/jetson-checks.txt
```

**Note down:**
- `DASH=` (the dashboard folder);
- the versions line;
- the yolo11n-pose path and SHA-256;
- whether section 6 starts with `c74227d2`;
- whether `lsusb` shows the Kinect;
- whether ports 8080, 8765 and 8766 are free;
- the Chromium path;
- the speech packages;
- the supabase.co HTTPS code.

**If it fails:**

| Problem | What to do |
|---|---|
| `DASH=NOT FOUND` | Rerun with `DASH=/path/to/dashboard bash ...`. |
| Versions line errors | Send me the error. Don't install anything. |
| No `yolo11n-pose.pt` | Start the dashboard once (it downloads the file), close it, and rerun the check. |
| Model hash isn't `c74227d2…` | Stop: it's the wrong model file. |
| Kinect not in `lsusb` | Check the USB 3 port and the power adapter. |
| No HTTPS | Fix the Jetson's internet first. The kiosk needs hosted Supabase. |

## 2. Fill in the config (Jetson)

```
cd ~/mira/pose-service
cp ~/mira-kit/config.ini.template config.ini   # git-ignored: never committed
nano config.ini        # replace <DASH>, <ABSOLUTE PATH>, <SHA-256 FROM CHECK 4>
export DASH=<dashboard folder from step 1>
LD_LIBRARY_PATH=~/freenect2/lib $DASH/.venv/bin/python -I -B run.py check --config config.ini
```
**Expect:** `model OK (sha256 c74227d2fe43...)`.

**If it fails:** the "refusing to start: …" message names the bad line. Fix that line and run the check again.

### 2b. Copy the scoring models (once)

This is the **only step that writes outside your home folder**: `/opt/mira/models/scoring`,
the path you chose, which needs `sudo`.

```
# laptop PowerShell
scp -r C:\Projects\MIRA-models\scoring <user>@<jetson-ip>:~/mira-models-scoring
# Jetson
sudo mkdir -p /opt/mira/models/scoring
sudo cp ~/mira-models-scoring/jetson_5fold_Es*.pt /opt/mira/models/scoring/
sha256sum /opt/mira/models/scoring/*.pt
```

**Expect:** the five hashes in `config.ini.template` `[scoring]`. Each must start
with: Es1 `38aafde8`, Es2 `1bb6530d`, Es3 `52cf8007`, Es4 `1c4a7dc9`, Es5 `636d388e`.

Then run the step 2 `check` again. **Expect:** `scoring models OK (E1-E5, pinned SHA-256)`.

**If you don't want scoring today:** set `enabled = false` in `[scoring]`. Everything
else works, including the exercise check and its warning; the overlay shows
"Not scored: scoring unavailable".

**For the presentation the template uses MIRA15 instead** (`[scoring] enabled = false`,
`[mira15] enabled = true`): step 2b is then not needed; do step 2c.

### 2c. Pin the MIRA15 checkpoints (once)

The MIRA15 weights stay in the dashboard folder (never in git). Print the SHA-256 of each one:
```
sha256sum $DASH/runs/all_seed14*/ex*/best.pt
```
**Expect:** one line per checkpoint (`<64 hex>  <path>`). Paste all of them under
`checkpoint_sha256sums =` in `[mira15]` in `config.ini`, **each line indented by 4 spaces**,
then run the step 2 `check` again. **Expect:** `MIRA15 scorer OK (3 models, sha256 …)`. The
service refuses to start while the list is missing, and whenever a checkpoint is missing,
extra or changed.

## 3. Close the dashboard

Only one program can use the Kinect. Close the Kinect Model Test Lab and Protonect, then:
```
ps -eo pid,args | grep -iE "kinect|protonect" | grep -v grep
```
**Expect:** nothing listed.

## 4. Start the pose service (terminal 1 on the Jetson)

```
cd ~/mira/pose-service
LD_LIBRARY_PATH=~/freenect2/lib $DASH/.venv/bin/python -I -B run.py serve --config config.ini
```
**Expect:**
- `model OK`;
- `scoring models OK (E1-E5, pinned SHA-256)`;
- `Kinect v2 opened via libfreenect2 (CudaPacketPipeline)`, or another pipeline name;
- `prediction feed on 127.0.0.1:8766 (source kinect_yolo)`;
- `MIRROR CHECK: stand facing the camera, raise your RIGHT arm …`.

**Note:** which packet pipeline it used.

**If it fails:**

| Message | Cause | What to do |
|---|---|---|
| `found no Kinect` | The Kinect is busy or not connected. | Repeat step 3, then replug the Kinect. |
| `YOLO model SHA-256 mismatch` | Wrong hash in `config.ini`. | Fix the hash in `config.ini`. |
| `scoring model for E… not found` / `SHA-256 does not match` | Step 2b not done, or a wrong file. | Redo step 2b, or set `[scoring] enabled = false`. |
| `checkpoint_sha256sums …` / `MIRA15 checkpoint … does not match` / `differ from the pinned list` | Step 2c not done, or the MIRA15 weights changed. | Redo step 2c; if the weights changed, ask Sara which set is right first. |
| `stopped: pose source failed: …` | Something failed after start. | Send me the whole log. |
| `ultralytics` or `pylibfreenect2` import error | Wrong Python or library path. | Check `$DASH` and the `LD_LIBRARY_PATH` prefix. |

## 5. FPS and mirror check

1. Stand 2.5–3 m in front of the Kinect, facing it, alone in view, whole body visible including your ankles.
2. Wait 10–20 s.
3. Raise your **RIGHT** arm straight above your head and hold it for 2 s.

**Expect in the log:**
- `camera: N frames/s, YOLO M ms/frame`, every 10 s;
- a mirror check line saying `passed`.

In terminal 2:
```
curl -s -H "X-MIRA-Agent: 1" http://127.0.0.1:8766/v1/health
```
**Expect:** `"mirrorCheck":"passed"`, plus `fps` and `inferMs`.

**Note:**
- two or three FPS / YOLO ms lines;
- the mirror check result.

**If the mirror check doesn't pass:**

| Result | What to do |
|---|---|
| `failed x_direction` | Set `flip_x = true` in `config.ini`, Ctrl+C, then redo steps 4–5. |
| `failed labels_swapped` | Set `swap_left_right = true` in `[camera]`, Ctrl+C, then redo steps 4–5. |
| Still `pending` after the arm raise | One person only, with shoulders and wrists in view. Step back a little and hold the arm higher for longer. |
| Below about 8 frames/s | Note it and continue: 4 s windows still work, but it matters for the results. |

## 6. Start the kiosk server (terminal 2)

```
python3 -m http.server --bind 127.0.0.1 8080 --directory ~/mira-kit/kiosk-dist
```
For the spoken count, serve `~/mira-kit/kiosk-dist-spoken` instead. Only one can run at a time:
Ctrl+C, change the folder, run it again, then reload Chromium.

**Expect:** `Serving HTTP on 127.0.0.1 port 8080`.

**If port 8080 is in use:** see check section 9. Stop whatever is using it, or tell me.

## 7. Open Chromium (terminal 3, on the Jetson's own screen)

```
chromium-browser --user-data-dir=$HOME/mira-kit/chromium-profile --no-first-run --kiosk http://127.0.0.1:8080
```
Use `chromium` instead if that's the path step 1 showed. Alt+F4 quits kiosk mode. Leave out `--kiosk` if you'd rather have a normal window.

Sign in as `mira.kiosk.demo@example.com`. The password is in `scripts/seed.env` on the laptop.

**Expect:** "Link MIRA to your phone", with a QR code and a countdown.

**Before signing in here,** close any laptop kiosk tab. Both use the same robot account.

## 8. Scan the QR with your phone

On the laptop, start the phone app:
```
cd C:\Projects\MIRA\mobile
npx expo start --clear
```
Open it in Expo Go using the `exp://…:8081` address Expo prints. The venue Wi-Fi address may differ from home.

1. Sign in as Ahmed Demo.
2. Tap **Scan QR to connect**, then **Link**.

**Expect:**
- **Phone:** "MIRA: Connected".
- **Kiosk, within about 5 s:** "MIRA is ready" with a **Start** button.

### 8b. Set the test doses (therapist app, once, before Session 2)

In the phone app, sign out, then sign in as the therapist
`mira.therapist.demo@example.com`. The password is `MIRA_DEMO_THERAPIST_PASSWORD`
in `scripts/seed.env`. Then, for Ahmed Demo:
- **E1 Arm Lift:** edit to **2 sets × 10 repetitions** (4 bouts);
- **E5 Squat:** edit to **2 sets × 10 repetitions** (4 bouts: two good, one wrong
  exercise, one deliberately poor).

The editor asks for sets, repetitions and rest; keep **rest at 0 s** for this test.
A session copies the dose when it starts, so do this **before Session 2**. Then sign in as
Ahmed Demo again; the robot stays linked.

**Note:** this changes Ahmed Demo's prescriptions on hosted Supabase. Old values
stay as history. After the test you can set them back (E1 2 × 5, E5 3 × 8).

**For the real demo, use multiples of 5 repetitions** (e.g. 2 × 10). Every 5
repetitions are one bout, like the KIMORE recordings the models learned from;
leftover repetitions aren't scored.

## 9. Session 1: start and get to Squat

1. On the kiosk, tap **Start**, then **Start Session**.
2. E1 Arm Lift: tap **I'm Ready**. On the live screen the overlay appears; check it shows numbers. Then tap **Skip Exercise** and confirm.
3. E3 Trunk Rotation: **Skip Exercise** again.
4. E5 Squat: tap **I'm Ready** and wait for the countdown.

**Expect:** the live Squat screen, with the overlay's **Repetitions · E5 Squat** section
showing a live signal and `source camera`.

**If the source stays `manual` or the signal shows `—`:** the pose service isn't
sending counts, or you're not visible. Check terminal 1 and step 5.

In this session the camera also counts squats (step 10). That's fine: Session 1 is
ended with **End Session**, so nothing from it is kept as a result.

## 10. Squat correctly for about 30 s (no warning expected)

Walk back to 2.5–3 m and squat steadily, about 10 squats.

**Expect:**
- the camera counts them ("this set +N" goes up);
- after the 5th counted squat, within a few seconds, a **Last bout · set 1 bout 1**
  line with `Check match · E5 Squat NN%` and PO / CF / TS;
- no stall check line, and no warning.

**Note:**
- the check's confidence and the PO / CF / TS of each bout;
- typical **motion** values while squatting.

A warning here is a **false warning**. If one appears, note the time and the overlay lines.

## 11. Lateral Tilt while Squat is on screen (warning expected after about 12–20 s)

Arms raised overhead, tilt your trunk slowly side to side. Start a stopwatch when
you begin, and **keep tilting** until the warning comes (or 40 s).

**Expect:**
- the camera counts no squats;
- after **about 12 s**, a **Stall check (12 s): different_exercise · E2 …** line;
- **between about 12 and 20 s**, the banner and voice: "That didn't look like Squat.
  Please follow the exercise on the screen." (it is held until the next counted
  repetition, or at most 8 s);
- **only one warning**, even if you keep tilting: the next stall checks run every
  12 s, but the gate allows at most one warning per 20 s and none twice for one bout.

**Note:**
- the seconds until the stall line, and until the banner;
- whether you heard the voice;
- the stall check's exercise and confidence (expected **E2** at 90% or more);
- whether any squat was (wrongly) counted while tilting.

Then squat again. The banner hides after about 10 s.

**If there's no warning after 40 s:** note the stall line.
- `uncertain · E2 …` means the model saw Lateral Tilt but under 0.9.
- `match · E5` means it took the tilt for a squat.
- **No stall line at all** means it never ran: check the overlay **motion** (it needs
  0.15 or more) and that the source is `camera`.

These are the results we need. It's not a reason to change anything on the spot.

**Banner but no voice:** speech isn't available in Chromium on this Jetson. Note the speech packages from check 12.

## 12. Stand still for 30 s (no warning expected)

Stand naturally, facing the screen, for 30 s.

**Expect:**
- no warning, and no new stall check line (standing still is below the movement gate).

**Note:**
- the **motion** values while standing still. These feed the movement-gate calibration.

**If a stall check runs or you get a warning:** note the motion values. The gate (0.15) is probably too low.

### End Session 1

Tap **End Session** and confirm. This cancels Session 1, which **doesn't** count as
"today's session", so Session 2 can start. If you did step 8b already, Session 2
uses the new doses.

## 13. Session 2: labelled repetition test and bout test (2 × 10 arm lifts, 2 × 10 squats)

This gives the real counting accuracy and the bout results.
- **The counting person:** someone else (or a video on your phone) counts the
  **real** repetitions. Count only complete movements: all the way down and back
  up, or all the way up and back down.
- **The tester:** does exactly 10 per set.
- **Don't** tap −1 / +1 during a set, except where bout 3 below says so; note any
  corrections afterwards instead.

1. On the kiosk, tap **Start**, then **Start Session**.
2. **E1 Arm Lift, 2 sets × 10 (4 bouts, all good):** tap **I'm Ready** and stand at 2.5–3 m. Then for each set:
   1. do 10 arm lifts at a calm pace: arms forward and up overhead, then back down;
   2. after the 5th and the 10th, a few seconds later, note the **Last bout** line;
   3. when the 10th is done, **before tapping anything**, read the overlay:
      **"this set +N"** is the camera count for the set;
   4. note it, then tap **Complete Set**. The screen may already show
      "Set complete. Tap Complete Set when you're ready." if the camera reached 10.
3. Tap **Complete Exercise**.
4. **E3 Trunk Rotation:** **Skip Exercise** (experimental, not part of this test).
5. **E5 Squat, 2 sets × 10:**
   - **Set 1 = bouts 1 and 2: good squats**, the same procedure as E1. Squat to at
     least about a right angle at the knees, stand fully up between squats, and
     keep the same steady pace in both bouts (the consistency check). Then **Complete Set**.
   - **Set 2, reps 1–5 = bout 3: deliberately the wrong exercise** (the stall check).
     Do **Lateral Tilt** instead (arms overhead, tilt side to side) until the
     warning comes (about 12–20 s, as in step 11). Then the **helper taps +1 five
     times**: that ends bout 3. A few seconds later the **Last bout · set 2 bout 1**
     line should say `Not scored: a different exercise`, and there should be **no
     second warning**.
   - **Set 2, reps 6–10 = bout 4: deliberately poor squats** (the sensitivity check).
     Fast and uneven, with the trunk leaning forward and the knees drifting in,
     **but deep enough to be counted** (just past a right angle). If the camera
     doesn't count one, the helper taps +1, and you note how many. Then **Complete Set**.
6. **Optional extras** (note them separately, after the counted sets): a few
   **half squats** (should NOT count), and a **pause at the bottom** for 3 s (should count once).
7. **Finish Session**, then **Finish**. The kiosk shows "Today's session is complete".

**Write down, for each set** (repetitions counted by the camera, not the taps):

| Exercise | Set | Real reps (counted by a person) | Camera ("this set +N") | Difference | Notes (missed when? extra when? source switched to manual?) |
|---|---|---|---|---|---|
| E1 Arm Lift | 1 | 10 | | | |
| E1 Arm Lift | 2 | 10 | | | |
| E5 Squat | 1 | 10 | | | |
| E5 Squat | 2 (reps 6–10, poor) | 5 | | | taps for bout 3: 5; extra taps in bout 4: |

**Bouts (from the overlay's "Last bout" line):**

| Exercise | Set · bout | Kind | Check (result · exercise · %) | PO | CF | TS | Not scored (reason) |
|---|---|---|---|---|---|---|---|
| E1 Arm Lift | 1 · 1 | good | | | | | |
| E1 Arm Lift | 1 · 2 | good | | | | | |
| E1 Arm Lift | 2 · 1 | good | | | | | |
| E1 Arm Lift | 2 · 2 | good | | | | | |
| E5 Squat | 1 · 1 (bout 1) | good | | | | | |
| E5 Squat | 1 · 2 (bout 2) | good (same as bout 1) | | | | | |
| E5 Squat | 2 · 1 (bout 3) | **Lateral Tilt (wrong)** | | — | — | — | expected `different_exercise` |
| E5 Squat | 2 · 2 (bout 4) | **deliberately poor** | | | | | |

**Bout 3 warning:** seconds until the stall line ___, until the banner ___, voice heard? ___, warnings in total ___ (expected 1).

**What to look for:**
- **Consistency:** E5 bouts 1 and 2 (the same good squats). The TS values should be
  close, within a few points. The models' typical error is about ±5 / 50.
- **Sensitivity:** bout 4 (poor) should score clearly **lower** than bouts 1–2.
- **The wrong exercise:** bout 3 not scored, one warning only.
- **Any other "not scored"** (`not_visible`, `two_people`, …): note the reason. That
  matters as much as the numbers.
- These are AI estimates for the therapist, not a clinical result.

**Also note:**
- whether the screen ever said **"Camera count not available right now"**, and when;
- the overlay **signal** range you saw:
  - E5: knee angle when standing and at the bottom;
  - E1: arms down and overhead.

  These tune the thresholds if counts are off.
- for `kiosk-dist-spoken`: whether the spoken numbers were in time and easy to hear.

**If the camera misses most repetitions:**
- watch the overlay signal: does it actually go past both thresholds?
- **E5** needs below 120° and back above 135°. If the bottom is around 125°, the
  threshold is too deep for this camera. Note the values; don't change them now.
- **If the phase shows `gap`:** joints are lost. Check distance, light, and whether the ankles are in frame.

## 14. Shut down

1. Unlink on the phone if you want to.
2. **Shut down:** Alt+F4 Chromium, then Ctrl+C in terminals 2 and 1.
3. The Kinect is free for the dashboard again.

## Updating later

1. **Laptop (me):** changes are pushed to `release/presentation` (each push with your
   approval). I build a new kit from that commit, with a new `RELEASE.txt` and
   `SHA256SUMS`.
2. **Jetson: get the new code.**
   ```
   cd ~/mira && git fetch && git status
   git pull --ff-only
   git log -1 --oneline
   ```
   - `git status` shows how far behind it is.
   - `--ff-only` refuses rather than merging if anything diverged.
   - The commit must match the new kit's `RELEASE.txt`.
3. **Jetson: the new kiosk build.**
   1. Keep the old one: `mv ~/mira-kit ~/mira-kit-previous`.
   2. Copy the new kit as in step 0, and run `sha256sum -c`.
4. **Restart:** Ctrl+C in terminals 2 and 1, then steps 4 and 6 again.
5. **Rollback:**
   1. `git -C ~/mira checkout <previous commit>`;
   2. `mv ~/mira-kit ~/mira-kit-bad && mv ~/mira-kit-previous ~/mira-kit`;
   3. restart.

## Cleanup (undo everything from this test)

```
rm -rf ~/mira ~/mira-kit ~/mira-kit-previous ~/mira-models-scoring
sudo rm -rf /opt/mira/models/scoring
rm ~/.ssh/mira_deploy ~/.ssh/mira_deploy.pub     # and remove the github-mira block from ~/.ssh/config
```

Then delete the deploy key on GitHub (**Settings → Deploy keys**).

## Send me afterwards

- `~/mira-kit/jetson-checks.txt`;
- the pose service log (terminal 1);
- your notes from steps 5 and 10–12;
- the **repetition table**, the **bout table** and the bout 3 warning line from step 13.

---

### Troubleshooting

| Symptom | Likely cause | What to do |
|---|---|---|
| Kiosk says "Today's session is complete" | A session was already finished today (Asia/Dubai date), for example Phase C after midnight Dubai time, or Session 1 was finished instead of ended. | Can't start another today without changing data. Tell me. |
| Repetitions never move on the screen | Counting falls back to manual (feed stale or person not visible), or the build without counting is served. | Check the overlay's repetition section and "source"; check that step 6 serves the `release/presentation` builds. |
| `run.py: No such file` | Started from the wrong folder. | The code is in `~/mira/pose-service` (step 0b), not in the kit. |
| No "Last bout" line after 5 counted repetitions | Fewer than 5 were counted (taps count too), or the bout is still being analysed. | Check "this set +N"; wait a few seconds. |
| "Last bout" says `Not scored: scoring unavailable` | `[scoring] enabled = false`, or the model files are missing. The check still runs. | Check terminal 1 for `scoring models OK`. |
| No stall check while doing the wrong exercise | Counting is manual (source `manual`), motion is below 0.15, or a squat was counted in the last 12 s. | Check the overlay source and motion. |
| Kiosk can't sign in | No internet, or Supabase is slow on the first request. | Check section 14 of the checks, then retry after 30 s. |
| Overlay shows `age` growing over 3 s | The pose service stalled or stopped. | Check terminal 1 for `stopped: …`. |
| Everything is `UNCERTAIN · joints not seen` | Too close, ankles out of frame, or poor light. | Step back; light from the front. |
| `more than one person` | Someone else is in view. | Clear the view, including posters or TV screens with people on them. |
