# MIRA 2.0 voice and assistant

MIRA 2.0 uses the original MIRA's voice and assistant (branch `mira-voice-scoring`,
`docs/mira_app_engineering.md`): the same models, prompts, conversation flow and safety
rules. This page lists what was reused, what was added for MIRA 2.0, and the few changes
needed to run it on a Windows laptop.

## 1. How it works (unchanged from the original)

| Part | Port | What it does | Model |
|---|---|---|---|
| voice service (`voice-service/`) | 8767 | microphone → utterances → text events | Vosk `vosk-model-small-en-us-0.15` |
| whisper.cpp `whisper-server` | 8770 | re-transcribes free speech; on the robot every utterance (`whisper_all = true`), on the laptop confident commands skip it (`whisper_all = false`, section 3) | `ggml-small.en-q5_1.bin`, `-l en` |
| whisper.cpp `whisper-server` (Arabic, opt-in) | 8771 | Arabic speech when the dashboard is set to AR (section 5) | `ggml-small-q5_1.bin`, `-l ar` |
| assistant service (`assistant-service/`) | 8768 | text + screen context → command or short reply | — |
| llama.cpp `llama-server` | 8769 | local language model, JSON schema output | Qwen2.5-0.5B-Instruct Q4_K_M |
| dashboard (`kiosk/src/voice/`) | 5173 | polls 8767, runs commands, speaks replies | browser speech, on-device voices only |

The conversation flow is the same as on the robot:

* exact commands from `phrases.json` ("next exercise", "skip") run at once;
* anything else goes to the assistant only when it contains MIRA's name ("MIRA, how many
  are left?"); a bare "MIRA" answers "Yes? I'm listening." and opens a 10-second window;
* the assistant checks red flags first (pain, dizziness, chest, breathing and others: fixed
  reply, exercise paused), then fatigue (fixed rest reply), then asks the model for
  `{command, reply}`; replies are filtered (no medicine, diagnosis, false promises or echoes).

There is no cloud provider: the original has none, so MIRA 2.0 has none. No API key is used.

## 2. What MIRA 2.0 adds

| Addition | Where | Why |
|---|---|---|
| Ported robot fixes `a32173b` (wake by name), `54e8eba` (Vosk text when Whisper fails), `a2cbff9` (never promise an action) | voice, assistant, kiosk | they were on the robot but not in MIRA 2.0's baseline |
| **Command guard** from the original design (eng. doc §4.3, never installed on the robot) | `logic.py` | measured on this laptop: the 0.5B model turned 7 of 10 plain questions ("how many reps do I have left") into `add-one`, on the original code too, which would change the rep count |
| Progress answers ("how many are left", "what set") from the dashboard's numbers | `logic.py` | the model said "4 of 10 left" when 6 were left |
| "How do I do this?" answered with the therapist's stored description, word for word | `logic.py` | the model sometimes said "I'm not sure how to do this exercise" |
| Fixed replies for medical questions ("do I have arthritis", "can I take ibuprofen") and plan changes ("should I do more sets") | `safety.py` | never diagnose, never change the prescription |
| Wider red flags (uncomfortable, "feels a bit strange") and a model `concern` field: any concern → the same fixed safety reply | `safety.py`, `llm.py` | health remarks the keyword list misses |
| Staff alert banner on the dashboard for every red flag | `VoiceProvider.tsx` | staff in the room see it until they tap "Staff checked" |
| Remote staff alerts: the same red flag is recorded (`staff_alerts`, kind only: pain / dizziness / discomfort / other) and shown on the therapist's phone (Home, polled every 15 s and on focus); "Staff checked" on the dashboard or "Checked" on the phone acknowledges it. Fire-and-forget with retry (2 / 5 / 10 s), never blocks speech or the session. In a group session it is a group alert (the robot cannot tell who spoke) | `kiosk/src/voice/staffAlert.ts`, kiosk-session `raise_staff_alert` / `acknowledge_staff_alert`, `mobile/src/components/therapist/StaffAlertsCard.tsx` | staff outside the room |
| Individual vs group context: patient's first name in individual sessions only; in group sessions no name, no score, no per-patient numbers | `assistant.ts`, `logic.py`, `llm.py` | a group screen is shared |
| Short conversation memory (4 exchanges, 10 minutes, in memory only), dropped when the dashboard returns to the idle/welcome screen | `logic.py`, `VoiceProvider.tsx` | follow-up questions |
| One speech queue for group sessions: one line at a time, safety > identity/position > guidance > encouragement, per-patient replacement, out-of-date lines dropped | `kiosk/src/voice/speechQueue.ts`, `GroupExerciseScreen.tsx` | announcements for different patients never talk over or cut off each other |
| Mic on/off, voice on/off and EN/AR buttons, always visible bottom left, kept in localStorage | `kiosk/src/voice/prefs.ts`, `VoiceProvider.tsx` | mic off is enforced by the voice service, not only in the page |
| Echo gate: the microphone is ignored while MIRA speaks and for `echo_tail_ms` after | `voice-service` (`/v1/voice/state`) | laptop speakers are next to the mic (measured: the mic picks up the speakers at RMS ~120, peak ~2000); the robot used a separate wireless mic |
| Offline phrase when the assistant cannot be reached (EN/AR) | `logic.py`, `VoiceProvider.tsx` | instead of silence; exact commands keep working |

## 3. Laptop adaptations (each one is the smallest change that works)

| Robot (Jetson) | Laptop | Reason |
|---|---|---|
| llama.cpp `b4600` built with CUDA | llama.cpp `b4600` prebuilt **Vulkan** | same tag; runs on the GPU without the 550 MB CUDA runtime download |
| whisper.cpp `v1.7.4` built with CUDA | whisper.cpp `v1.7.6` prebuilt **BLAS (CPU)**, 8 threads | `v1.7.4` has no Windows binaries; the CPU keeps the GPU for the pose model |
| `arecord` (ALSA) | `sounddevice` (Windows audio) | no ALSA on Windows |
| separate wireless mic | echo gate | see above |

The models are the robot's, byte for byte (SHA-256 pinned in `scripts/setup-voice.ps1`).

**Whisper speed on the laptop (`whisper_all = false`, the laptop default).** whisper.cpp on
this CPU takes ~4 s per utterance. With `whisper_all = false` (an original option) a command
Vosk hears confidently (`command_confidence`) runs at once and only free speech goes to
Whisper. Measured 16 December 2026 (synthetic speech fed through the real Vosk + Whisper):

| Setting | "next exercise" | "how many reps do I have left" |
|---|---|---|
| `whisper_all = true` | ~4.1 s (first call 12 s) | 4.1 s |
| `whisper_all = false` | 1.3 s (Vosk) | 1.5 s (Vosk) |

**Fix (16 December 2026):** whisper-server v1.7.6 answered `[BLANK_AUDIO]` for short clips
unless the request carries `no_timestamps=true`; the transcriber now always sends it
(older servers ignore it). Before the fix the laptop's Whisper never returned text and
free speech fell back to the Vosk text.

## 4. Setup and configuration

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup-voice.ps1     # ~700 MB, under models\ (git-ignored)
py -3.12 -m venv voice-service\.venv
voice-service\.venv\Scripts\pip install numpy sounddevice vosk
copy voice-service\config.example.ini voice-service\config.ini           # edit the two paths
copy assistant-service\config.example.ini assistant-service\config.ini
```

`voice-service/config.ini` (`[voice]`): the original keys, plus `echo_tail_ms` (0–3000, default
700). On Windows `device` is `default` or part of the microphone's name.

`assistant-service/config.ini` (`[assistant]`): `llm_url`, `timeout_s` (original), plus
`language` (`en` default, `ar`), `memory_turns` (0–10, default 4), `memory_minutes` (1–120,
default 10). Both `config.ini` files are git-ignored. The assistant needs only the Python
standard library; it runs with the voice service's venv.

The dashboard needs `VITE_MIRA_VOICE_ENABLED=true` and `VITE_MIRA_ASSISTANT_ENABLED=true`.
`scripts\start-mira2.cmd` sets both for the dashboard it starts, without changing `kiosk\.env`.

## 5. Arabic (opt-in)

The original models are English only: Whisper `small.en` with `-l en` and Vosk `en-us`
cannot hear Arabic, and Windows has no Arabic voice installed on this laptop. What works
without new models:

* the EN/AR button; Arabic fixed replies (red flags, rest, medical, plan, progress, offline)
  and Arabic red-flag and fatigue keywords;
* Arabic text is never spoken with an English voice: with no Arabic voice it is shown as a
  caption only.

**Arabic speech recognition (added 16 December 2026, opt-in, English path unchanged):**

* `scripts\setup-voice.ps1` downloads the multilingual `ggml-small-q5_1.bin` (~190 MB,
  SHA-256 pinned) into the git-ignored `models\assistant\models\`;
* `scripts\start-mira2.ps1` starts a **second** whisper-server on 8771 with `-l ar` when that
  file exists. A second server, not a per-request switch, because `small.en` is an
  English-only model: no request parameter makes it hear Arabic, and loading a different
  model per request would stall every English command;
* the dashboard sends its language with the mic state (`POST /v1/voice/state`
  `{"language": "ar"}`); while it is `ar` and `whisper_ar_url` is set, every utterance goes to
  the Arabic server (Vosk's English command guesses are ignored) and Arabic text is kept;
* `en` (the default) behaves exactly as before. Vosk stays English.
* Checked on the laptop: the 8771 server loads and transcribes (English audio, 3 s). There is
  no Arabic voice on this laptop to generate Arabic audio, so **Arabic recognition with a
  person speaking is untested** (checklist A6.13).

**Arabic speech output:** the dashboard uses an on-device Arabic browser voice if Windows has
one, otherwise the reply is a caption only. Installing the Windows Arabic speech pack needs
administrator rights (not done): from an **elevated** PowerShell

```powershell
Get-WindowsCapability -Online | Where-Object Name -like 'Language.TextToSpeech~~~ar-*'   # e.g. ...~~~ar-SA~0.0.1.0
Add-WindowsCapability -Online -Name '<the exact name listed>'
```

or Settings → Time & language → Language & region → Add a language → Arabic (with
"Text-to-speech"). Restart the browser afterwards.

**Replies:** in a short test the 0.5B model answered some Arabic chat in English or
   echoed it; free Arabic conversation would need a larger model (the robot could not
   run Qwen2.5-1.5B fast enough: 4–9 s per reply).

## 6. Privacy

* Everything runs on the laptop (loopback only). No text or audio leaves it.
* Group screens send no name and no score to the model, and replies never contain them.
* Conversation memory is in RAM only, at most 20 conversations, gone after 10 minutes or
  when the dashboard returns to the idle screen. The service logs only the length of what
  was said, never the words.
* Only on-device browser voices are used (never network voices).
* Remote staff alerts store only a fixed kind (pain / dizziness / discomfort / other), the
  robot, the session or group, and the time; the kind is classified on the robot and the
  words are never sent or stored. Patients cannot read alerts.

## 7. Tests

```powershell
cd assistant-service; ..\voice-service\.venv\Scripts\python -m pytest -q tests   # 32
cd voice-service;     .venv\Scripts\python -m pytest -q tests                      # 45
cd kiosk; node --test src/voice/*.test.ts src/speech/*.test.ts                    # includes staffAlert.test.ts
```

Real-model results on this laptop (RTX 4070 Laptop, 15 December 2026) are in the
LLM + voice report. Physical checks with a person speaking are in
`physical-testing-checklist.md`.
