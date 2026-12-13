# Install the presentation stack on the Jetson (from `~/mira`)

Replaces the code, configs and kiosk build in `~/mira_dashboard` with
`feat/presentation-voice`. The MIRA15 release and weights (`MIRA15/`), the models
(`models/`), the assistant build (`assistant/`), `logs/` and `results/` stay where they are.
Everything comes from the clone in `~/mira`: no scp.

What you get: camera repetition counting, the exercise check and a **MIRA15 score per bout
of 5 repetitions, spoken to the patient** and saved for the therapist, and voice commands.
**Assistant off.** KIMORE scoring is off. Hosted Supabase must already have migration
`20261205120000` and kiosk-session v6 (done 2026-12-05).

Run everything as `jetson`. Each step says what to expect; if something else appears, stop.

## 1. Get or update the code

First time:
```
git clone --branch feat/presentation-voice https://github.com/LamyaFS/MIRA-Capstone.git ~/mira
```
Later:
```
git -C ~/mira pull
```
Then:
```
git -C ~/mira log -1 --oneline
```
**Expect:** the latest commit of `feat/presentation-voice` on GitHub.

## 2. Stop Sara's stack and keep a copy (the copy is made only once)

```
bash ~/mira_dashboard/stop.sh
B=~/sara-stack-2026-12-05
if [ -d "$B" ]; then echo "copy already exists: $B (kept)"; else
  mkdir "$B" && cd ~/mira_dashboard && cp -a pose-service voice-service assistant-service config kiosk_dist *.sh "$B"/ && ls "$B"; fi
```
**Expect:** `stopped`, then the list of copied items (or "copy already exists"). The `if`
keeps Sara's original copy safe when you repeat this after a later `git pull`.

## 3. Check for files that only exist in the current install

```
for d in pose-service voice-service assistant-service; do
  diff -rq ~/mira/$d ~/mira_dashboard/$d | grep -v __pycache__ | grep "Only in /home/jetson/mira_dashboard"; done
```
**Expect:** at most `Only in /home/jetson/mira_dashboard/voice-service: phrases.json`
(step 4 copies the new one). Anything else: stop and check it first; step 4 replaces
these folders (the copy from step 2 keeps Sara's version).

## 4. Install from `~/mira`

```
cd ~/mira
for d in pose-service voice-service assistant-service; do rm -rf ~/mira_dashboard/$d && cp -a $d ~/mira_dashboard/$d; done
cp jetson/kiosk-stack/phrases.json ~/mira_dashboard/voice-service/phrases.json
cp jetson/kiosk-stack/*.sh ~/mira_dashboard/
cp jetson/kiosk-stack/config/{pose.ini,voice.ini,assistant.ini,firefox-user.js} ~/mira_dashboard/config/
cp jetson/kiosk-stack/config/firefox-user.js ~/mira_kiosk_profile/user.js
rm -rf ~/mira_dashboard/kiosk_dist && cp -a jetson/kiosk-stack/kiosk-dist ~/mira_dashboard/kiosk_dist
sed -i 's/^ASSISTANT_ENABLED=.*/ASSISTANT_ENABLED=false/' ~/mira_dashboard/config/assistant.env
grep ASSISTANT_ENABLED ~/mira_dashboard/config/assistant.env
cmp jetson/kiosk-stack/phrases.json kiosk/src/voice/phrases.json && echo "phrases match the kiosk build"
```
**Expect:** `ASSISTANT_ENABLED=false` and `phrases match the kiosk build`.

`kiosk-dist` has the **debug overlay ON** (for the live test: it shows "Score saved" or
"Score not saved: …"). For the presentation use `kiosk-dist-nodebug` (step 8).

`config/assistant.env` is not in git and is only edited (one line). `config/python` is
kept (`/usr/bin/python3`).

## 5. Checks

```
cd ~/mira_dashboard/pose-service && LD_LIBRARY_PATH=$HOME/freenect2/lib /usr/bin/python3 -B -m pose_service check --config ../config/pose.ini
cd ~/mira_dashboard/voice-service && /usr/bin/python3 -B -m mira_voice check --config ../config/voice.ini
```
**Expect:**
- `model OK (sha256 c74227d2fe43...)`
- `MIRA15 scorer OK (3 models, sha256 ...)`. Before loading, the service checks the
  SHA-256 of all 15 checkpoints (`runs/all_seed145-147/ex1-5/best.pt`) against
  `[mira15] checkpoint_sha256sums` in `config/pose.ini`.
- `voice model OK, N phrases, microphone ...`

**If it fails:** `refusing to start: ...` names the problem.

| Message | What to do |
|---|---|
| `MIRA15 checkpoint ... does not match its pinned SHA-256` / `differ from the pinned list` | The weights changed or a file is missing. Don't edit the hashes; ask Sara which set is right. |
| `MIRA15 release not found` | `~/mira_dashboard/MIRA15` is missing or moved. |
| `[mira15] ...` / `[camera] ...` config errors | `config/pose.ini` was edited; copy it again from `~/mira` (step 4). |

## 6. Start

```
bash ~/mira_dashboard/start.sh
```
**Expect** (from `status.sh` at the end):
- `pose service running`; pose service health with `"fps"` and `"scoring":true`;
- voice service health;
- assistant, llm and whisper: `not running` (assistant off);
- `dashboard: 200`;
- the kiosk opens full screen.

Logs: `~/mira_dashboard/logs/`. Check at any time with `bash ~/mira_dashboard/status.sh`.

## 7. Live test (one session)

1. In the therapist app, give a patient an exercise in multiples of 5 (for example Squat,
   2 sets × 10).
2. On the patient's phone, scan the robot's QR code, then **Start on MIRA**.
3. After every 5 counted repetitions:
   - MIRA says the score ("You scored ... out of 50 ...", or "About ... That's a rough
     estimate ..." when it couldn't see you well);
   - the overlay shows **Score saved**.
4. Finish the session.
5. Then: the saved rows are checked (`model_kind = mira15`), and the session is opened in
   the therapist app (TS out of 50 per bout, set and exercise averages, "Low confidence"
   where it applies).

## 8. For the presentation: the build without the overlay

```
bash ~/mira_dashboard/stop.sh
rm -rf ~/mira_dashboard/kiosk_dist && cp -a ~/mira/jetson/kiosk-stack/kiosk-dist-nodebug ~/mira_dashboard/kiosk_dist
bash ~/mira_dashboard/start.sh
```

## Rollback to Sara's stack

```
bash ~/mira_dashboard/stop.sh
cp -a ~/sara-stack-2026-12-05/. ~/mira_dashboard/
bash ~/mira_dashboard/start.sh
```
This restores Sara's code, configs and kiosk build, including `ASSISTANT_ENABLED=true`.
Hosted Supabase works with both kiosks.

## Privacy on the robot

- MIRA speaks each score out loud: anyone in the room hears it. Tell test participants first.
- `~/mira_dashboard/results/mira15_scores.jsonl` gets one line per scored bout (time,
  exercise, score; no names). Delete it after each test day.

See `docs/privacy.md` and `docs/scoring.md`.
