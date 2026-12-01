"""Export legacy-parser results as JSON so the TypeScript port can be checked
against them.  Read-only use of core.py; nothing here changes its behaviour.

  ../.venv/bin/python crosscheck.py ../fixtures/demo_SYNTHETIC.csv \
      "0,0\n0,24\n8,24\n8,0" > ../fixtures/legacy_crosscheck_SYNTHETIC.json

Note: core.parse_corners uses np.cross on 2-D vectors, which NumPy >= 2.0
rejects. Run this with numpy<2 (see MIGRATION_NOTES.md).
"""
import json
import sys

import numpy as np

from core import parse_csv, split_laps, lap_data, overlay_summary, parse_corners, closest_reference


def main(path: str, corners_text: str) -> None:
    with open(path, "rb") as fh:
        df, warnings = parse_csv(fh.read())
    laps, lap_warnings = split_laps(df)
    corners = parse_corners(corners_text.replace("\\n", "\n"))
    out = {
        "n": int(len(df)),
        "elapsed_last": float(df.elapsed_s.iloc[-1]),
        "warnings": warnings + lap_warnings,
        "laps": [],
    }
    for lap in laps:
        d = lap_data(df, lap)
        s = overlay_summary(d)
        dev, _ = closest_reference(d["Position.x"].to_numpy(float), d["Position.z"].to_numpy(float), corners)
        out["laps"].append({
            "label": lap.label,
            "start_idx": lap.start_idx,
            "stop_idx": lap.stop_idx,
            "complete": lap.complete,
            "duration": float(d.lap_time_s.iloc[-1]),
            "configuration": s["configuration"],
            "multiple": bool(s["multiple"]),
            "config_history": s["config_history"],
            "active_s": s["active_s"],
            "intervals": [[float(a), float(b)] for a, b in s["intervals"]],
            "events": s["events"],
            "dev_mean": float(np.mean(dev)),
            "dev_max": float(np.max(dev)),
            "dev_sample": [float(v) for v in dev[:: max(1, len(dev) // 25)]],
        })
    json.dump(out, sys.stdout, indent=1)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
