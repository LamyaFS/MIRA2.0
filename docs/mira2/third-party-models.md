# Model checkpoints — origin and licences

This file is included in `MIRA2-models.zip` as `models/THIRD_PARTY_NOTICES.md`.
The checkpoints are distributed only through the private GitHub Release of this
repository (v2.0.0). Licence texts referred to below must stay with the files.

| File(s) in `models/` | Origin | Licence | Notes |
|---|---|---|---|
| `kivo_stgcn_classifier_yolo12.pt` | MIRA project (exercise recognition, 12-joint ST-GCN), trained on KIMORE | Project model | Research/educational use. KIMORE data itself is **not** included (obtain it from its authors under their terms). |
| `MIRA15/MIRA15/` (code + `runs/ms_fold0-4`, `runs/ms_all_seed145-147`) | MIRA project (MIRA15 movement-quality scorer release), trained on KIMORE | Project model | Same as above. Only the 8 deployed ensemble runs are included. |
| `yolo11s-pose.pt` | Ultralytics YOLO11 | AGPL-3.0 (https://github.com/ultralytics/ultralytics/blob/main/LICENSE) | Unmodified weights. Source code: https://github.com/ultralytics/ultralytics. Conveying to others is subject to AGPL-3.0 sections 4–6. |
| `face/face_detection_yunet_2023mar.onnx` | OpenCV Zoo, YuNet | MIT, Copyright (c) 2020 Shiqi Yu | MIT notice below. |
| `face/face_recognition_sface_2021dec.onnx` | OpenCV Zoo, SFace | Apache-2.0 | Same Apache-2.0 text as `motionbert/MotionBERT/LICENSE`. Unmodified. |
| `motionbert/MotionBERT/` (code at commit 705d3a95…) and `motionbert/checkpoint/…/best_epoch.bin` (MotionBERT-Lite) | Walter0807/MotionBERT | Apache-2.0 (`motionbert/MotionBERT/LICENSE`, Copyright 2023 Active3DPose Authors) | Used only for the EXPERIMENTAL webcam mode. No separate checkpoint terms are published. |

Not included (downloaded by `scripts/setup-voice.ps1`, each pinned by SHA-256):
Qwen2.5-0.5B-Instruct GGUF (Apache-2.0), whisper.cpp models and binaries (MIT),
llama.cpp binaries (MIT), Vosk small-en-us 0.15 (Apache-2.0).

## MIT licence (YuNet)

Copyright (c) 2020 Shiqi Yu

Permission is hereby granted, free of charge, to any person obtaining a copy of this
software and associated documentation files (the "Software"), to deal in the Software
without restriction, including without limitation the rights to use, copy, modify,
merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to the following
conditions:

The above copyright notice and this permission notice shall be included in all copies
or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR
THE USE OR OTHER DEALINGS IN THE SOFTWARE.
