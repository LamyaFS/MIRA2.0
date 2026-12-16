"""Diagnostics (not part of the results): axis-sign check of the lifted skeleton."""
import os
import sys
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).parent))
import evaluate as ev
recs = [r for r in ev.records(Path(os.environ["KIMORE_ROOT"])) if r["split"] == "TESTING"]
L = ev.mb.MotionBERTLifter()
for r in [x for x in recs if x["exercise"] in (1, 3)][:4]:
    xyz25 = ev.fill_time(ev.read_skeleton(r["path"])[..., :3].astype(np.float64))
    g = ev.stgcn_input_genuine(xyz25)
    l = ev.stgcn_input_lifted(ev.lift(L, xyz25, None))
    for name, flip in (("as is", (1, 1, 1)), ("-z", (1, 1, -1)), ("-x", (-1, 1, 1)), ("-x-z", (-1, 1, -1))):
        e = ev.joint_errors(g, l * np.array(flip))
        print(r["subject"], "E%d" % r["exercise"], name, round(e["root_scale_mm"]), round(e["depth_error_mm"]))
    gc = g - 0.5 * (g[:, 6:7] + g[:, 7:8]); lc = l - 0.5 * (l[:, 6:7] + l[:, 7:8])
    # wrist (L=4) forward/back range: genuine vs lifted (scaled by torso)
    tg = np.median(np.linalg.norm(0.5*(g[:,0]+g[:,1]) - 0.5*(g[:,6]+g[:,7]), axis=-1))
    tl = np.median(np.linalg.norm(0.5*(l[:,0]+l[:,1]) - 0.5*(l[:,6]+l[:,7]), axis=-1))
    print("  wrist z range (torso units) genuine %.2f lifted %.2f; y range genuine %.2f lifted %.2f" % (
        np.ptp(gc[:, 4, 2]) / tg, np.ptp(lc[:, 4, 2]) / tl, np.ptp(gc[:, 4, 1]) / tg, np.ptp(lc[:, 4, 1]) / tl))
    print("  corr wrist z (genuine vs lifted): %.2f" % np.corrcoef(gc[:, 4, 2], lc[:, 4, 2])[0, 1])
