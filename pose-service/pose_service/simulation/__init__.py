"""DEVELOPMENT-ONLY simulation of the camera side of the MIRA2 pose service.

    .venv\\Scripts\\python -m pose_service.simulation --config config.sim.ini

What is simulated, and nothing else:
  * the camera + YOLO + ByteTrack stage: scripted synthetic people (metric 3D
    joints, track ids, boxes) are fed to the REAL pipeline (SlotHub, identity
    manager, rep counters, visibility, bout buffers, set records, HTTP API);
  * face recognition: each synthetic person has a random 128-d unit vector
    (not biometric data) presented as their "face code";
  * exercise recognition: a transparent rule on the synthetic skeleton
    (which joint group moves) replaces the ST-GCN model;
  * scoring: SYNTHETIC scores, marked by the fixed `SYNTHETIC_SCORE_SHA256`.

Nothing here is a model prediction, a camera measurement or evidence of
accuracy. `serve` (the real service) never imports this package; the
simulation listens on its own port (8779 by default) and reports
`"simulation": true` in /v1/health.
"""
