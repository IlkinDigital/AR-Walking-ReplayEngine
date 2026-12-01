# LabChase Replay Studio

A local-first browser app for replaying Quest 3 recordings from the LabChase AR
walking-safety study. It reconstructs the participant's headset pose, the moving
capsule, the track used for each lap and every overlay event on one
synchronised clock, and it keeps recorded, derived and illustrative content
visibly apart.

It reads two recording formats:

- **`labchase_replay_v1`**, the current Quest app's four-file session export.
  See [the section below](#labchase_replay_v1-sessions) and the full contract
  in [docs/REPLAY_V1_FORMAT.md](docs/REPLAY_V1_FORMAT.md).
- **Legacy single-CSV recordings**, handled by the original parser with its
  original limitations. See [Legacy CSV recordings](#legacy-csv-recordings).

The format is detected from file headers. Everything runs in the browser.
Files are read locally and nothing is uploaded. No Python or Streamlit server
is needed.

## Run it

Requires Node.js 22 or later (developed on Node 25).

```bash
npm install
npm run dev          # http://localhost:5173
```

Production build (static files in `dist/`, which any static file server can serve):

```bash
npm run build
npm run preview      # http://localhost:4173
```

Checks:

```bash
npm run typecheck    # TypeScript, no emit
npm test             # Vitest: v1 import/validation/overlay/geometry/playback, quaternion conversion,
                     # legacy parser, laps, overlays, geometry, targets, legacy parity
npm run e2e          # Playwright against the dev server (uses installed Google Chrome)
```

`npm run e2e` uses your installed Chrome. To use Playwright's bundled browser instead, run
`npx playwright install chromium` and then `PW_CHANNEL= npm run e2e`.

To try the app without a recording, click **Try the Quest session demo** (v1)
or **Try the demo (legacy CSV)**. Every view marks a demo as SYNTHETIC. The
same files can be written to `fixtures/` with `npm run fixtures`. The v1
session goes to `fixtures/LabChaseReplay/SYNTHETIC_2026-11-20_P07/`.

## labchase_replay_v1 sessions

### Opening a session

The Quest app writes `LabChaseReplay/<session_id>/` containing `samples.csv`,
`events.csv`, `corners.csv` and `centerline_colliders.csv`. Any of these works:

- **Open folder**, or drag the folder onto the page.
- **Open files** with all four CSVs selected, or drag them in.
- A **ZIP** of the folder.
- **`samples.csv` alone**. Overlay timing is then sample-resolution, lap status
  is unknown, and no track or centerline is available. Each of these is listed
  under *Validation*.

Files are matched by header and `session_id`, not by name. Files from another
session are ignored and listed.

### What changes compared with legacy recordings

| | Legacy CSV | labchase_replay_v1 |
| --- | --- | --- |
| Head orientation | none (Pitch/Yaw are target-relative) | **recorded quaternion**, slerped, plus a head-forward ray |
| Capsule | unknown, or the opt-in simulation | **recorded position and rotation**. The simulation is never used. |
| Track | hard-coded 36.534 × 14.7 m | **recorded corners per lap**. Borrowed snapshots and the opt-in nominal layout are labelled. |
| Walking centerline | not available | **reconstructed** from the recorded BoxColliders |
| Overlay | manager start/stop markers | **enabled / GameObject active / flashing** from events, as exact steps |
| Laps | Start/Stop markers | `lap_id` with `LAP_STARTED` / `LAP_ENDED` and completed / aborted status |
| Clock | Quest time of day | `elapsed_s`, shared by all files |

### Validation

The *Validation* panel reports problems by file and line. It checks:

- session association, schema, required and expected columns
- why a file could not be opened: read failure, incomplete read, empty file,
  CSV parse error, missing header, no data rows, wrong schema, empty
  `session_id`, mismatched sessions, missing `samples.csv`. Each is reported
  with its own message, and the parser's diagnostics are logged to the
  console as `[ReplayEngine import]`.
- empty, non-numeric and non-finite cells (shown as unavailable, never zero)
- truncated final rows (interrupted recordings)
- duplicate samples and timestamps, non-monotonic time
- sample gaps and effective rate (measured, never assumed 50 Hz)
- tracking loss
- quaternion normalisation
- lap-id consistency, missing or duplicate lap events, events on the wrong
  lap, completed versus aborted laps
- four corners per lap and corner frame consistency
- Corner0 scale, and Corner0 moving during a lap
- collider reconstructability
- world versus Corner0 frame consistency
- the overlay cross-check of event-derived state against sample snapshots

### Playback

- **Positions** interpolate linearly and **rotations** by slerp, only between
  neighbouring valid samples.
- **Across a gap, an untracked sample or a missing value** the pose is held at
  the last sample. The HUD shows a warning and path lines break there.
- **The timeline** covers the lap plus 1 s after `LAP_ENDED` and shows rows for:
  - lap state: running, returning, paused, gaps, tracking loss, track moved,
    and the `LAP_STARTED` / `LAP_ENDED` ticks
  - overlay enabled, with configuration labels
  - GameObject pulses
  - flashing
  - other events
- **Event jumping:** `,` / `.` or the ⟪ ⟫ buttons.
- **Charts:**
  - overlay state
  - headset speed
  - capsule speed (measured and commanded)
  - head–capsule distance
  - target-relative yaw and pitch
  - distance to the waypoint route
  - centerline deviation
  - head yaw, pitch and roll
  - head turn rate
  - acceleration
  - head height

  All share the playhead and the overlay shading.

### Limitations

These timestamps are Unity GameObject state changes, not photon onset at the
display. A requested FOV is not a measured angular coverage. The overlay panel
in 3D is a marker, not a calibrated stimulus.

The body, arms, legs and gait are illustrative, because the Quest records the
headset only. Route distance is not lane deviation.

Corner moves within a lap cannot be detected, only Corner0 moves. See
[docs/REPLAY_V1_FORMAT.md](docs/REPLAY_V1_FORMAT.md#to-verify-with-a-real-export)
for the assumptions to verify against the first real export.

## Legacy CSV recordings

Everything below describes the original single-CSV workflow. It is unchanged.

## Inputs

### Quest CSV (required)

The usual header is:

```
Time,Distance,Corner,Flashing,Start/Stop,Position.x,Position.y,Position.z,Pitch,Yaw,Roll,Deviation
```

- **Required:** `Time` (`HH-mm-ss.fff`) and `Position.x/y/z`. Every other column is optional.
- **Tolerated** (each one is reported in the *Data quality* panel):
  - trailing commas
  - repeated header rows
  - blank rows
  - short rows
  - midnight rollover
  - rows without a valid time or position (dropped)
  - header names that differ only in case or punctuation
- **Optional extras:**
  - inline `Target.x/y/z` (or `Capsule.*` or `Robot.*`) columns
  - head-orientation quaternion columns: a prefix containing `Rot`, `Quat` or `Orient`, plus `x y z w`, for example `HeadRotation.x … HeadRotation.w`

### Coordinate system and track (built in)

The whole replay uses one **Corner0-relative** frame in metres:
- Corner0 is the origin.
- X/Z is the ground plane and +Y is up.
- In the top-down view, +X points right and +Z points up.

Quest `Position.x/y/z` comes from `Points[0].InverseTransformPoint(mainCamera.transform.position)`, so it is already in this frame. It is used exactly as logged, with no offset, rotation or scaling. The head is drawn at its recorded Y.

The LabChase track lives in one place, `src/geometry/trackConfig.ts`:

| Corner | x (m) | z (m) |
| --- | --- | --- |
| Corner0 | 0 | 0 |
| Corner1 | 0 | 14.7 |
| Corner2 | 36.534 | 14.7 |
| Corner3 | 36.534 | 0 |

That makes the track 36.534 × 14.7 m. The capsule starts at (2.4384, 0, 0), 2.4384 m along +X from Corner0.

The capsule travels **counter-clockwise** seen from above: Corner0 → Corner3 → Corner2 → Corner1 → Corner0. From its start it heads along +X toward Corner3. This is the reverse of the order the corners are listed in. `TRACK.direction` and `TRACK.travelOrder` set it, and the track arrows, the simulated capsule and the synthetic demo all follow it. These values are the Unity Inspector world positions minus Corner0 (world −3.864, 0.72, 0). Never use the world values, such as x = 32.67, in the replay.

If a session used a different layout, open **Reference track → Use different corners for this session** and enter four Corner0-relative `x,z` pairs, or import a track JSON. An override like this:
- is labelled *Custom track* everywhere
- applies only to the current recording
- resets to the LabChase track when another file is opened

`fixtures/labchase_track.json` shows the JSON format.

### Coordinate diagnostics and diagnostic alignment

**Reference track → Coordinate diagnostics** is a collapsible panel. It shows:
- the frame, the track size and the corner coordinates
- the raw headset X/Y/Z extents for the lap and the whole file
- the lap's start, end and current positions
- the share of samples within 1 m and 3 m of the route
- a to-scale top-down sketch

It also lists plain-language observations. For example, mostly negative X/Z is what a Corner0 transform rotated 180° would produce, and swapped X/Z spans point to a 90° rotation. Nothing is corrected automatically.

**Diagnostic alignment** is off by default and resets for each recording. It rotates the displayed path about Corner0 (yaw, in the Unity convention) and then shifts it in X/Z. It is for visual comparison only:
- Raw positions, raw deviation and the raw export columns never change.
- Aligned values appear separately, dashed and labelled *aligned* or *diagnostic*. In exports they go in `diag_*` columns and under `horizontalDeviationAlignedDiagnostic`.
- While it is on, the untouched recording stays visible as a dashed line.

### Capsule CSV (optional)

`Time,Target.x,Target.y,Target.z` (or `Capsule.*` or `Robot.*`), taken from the
same Quest clock and coordinate frame. It is aligned by timestamp and linearly
interpolated between valid samples only. Outside its coverage the capsule is
hidden, never extrapolated.

## What is data-driven and what is illustrative

| Shown | Status |
| --- | --- |
| Headset path, head marker, floor ring, XYZ readout | **Recorded** (interpolated between samples for smooth playback) |
| Lap segmentation, complete/incomplete status | **Recorded** (`Start/Stop`) |
| Overlay-active shading, ON/OFF ticks, configuration (angle, orientation, eyes, screen), mixed-configuration warnings, state carried across laps | **Recorded** (`Flashing` manager state, forward-filled over the whole file) |
| Unknown and uncertain overlay spans | **Recorded absence**: no decodable marker yet, or an undecodable one |
| Track rectangle, corner labels, edge lengths, capsule start marker, 1 m grid | **Configured** from `trackConfig.ts` (or a labelled per-session override). The **Floor** / **Raw heights** viewport toggle only moves these drawings onto an estimated floor under the avatar's feet, or back to their recorded heights. Data is never changed. Corner coordinates are listed in the Details tab, not in the viewport. |
| Horizontal deviation, nearest-point connector, path colour by deviation, deviation statistics | **Computed** from the raw recorded positions against the track. With a diagnostic alignment on, a separately labelled aligned value is also shown. |
| Path shown rotated or shifted | **Diagnostic display** only, labelled; the raw path stays visible as a dashed line |
| Speed and acceleration lanes, mean/max speed | **Derived** from the recorded headset positions (see below) |
| Distance, legacy Deviation, Pitch/Yaw/Roll lanes | **Recorded**, shown as logged with their caveats |
| Capsule, solid blue | **Recorded**, only when real coordinates are supplied |
| Capsule, dashed wireframe tagged "Simulated capsule" | **Simulated**: constant speed, counter-clockwise from the known start (2.4384, 0). Excluded from every metric and export. |
| Body, legs and feet | **Illustrative**: static, front/back-symmetric mannequin. No gait. |
| Facing → "Travel dir." | **Illustrative**: direction of recent horizontal motion, not gaze |
| Facing → "Recorded" | **Recorded quaternion**, slerped. Available only when such columns exist. |
| Amber halo under the avatar | Marks that the overlay manager is on. It does not show individual flashes. |
| Overlay screen panel beside the avatar | Shown for the whole recorded overlay-on interval. Its face follows the logged configuration: BSOD blue or white; square, wide (Horizontal) or tall (Vertical). It faces the camera and grows when zoomed out. It does not blink, and it is not the true angular size or position in the participant's view. |

All distances are in **metres**, Corner0-relative.

## Using the viewer

- **Timeline:**
  - The *Overlay* lane above the scrubber shows the current lap.
  - The *Recording* strip below shows the whole file; click a lap block to open that lap.
  - Click an ON/OFF tick to jump to it. Tooltips give the raw marker, CSV line and Quest clock time.
- **Chart:** hovering previews that instant (a ghost marker appears in 3D). Click or drag to seek. Use the lane chips to choose what is plotted.
- **Camera:** a recording opens in *Follow participant*. Isometric, top-down and free orbit are the other presets, plus fit and reset (reset returns to Follow). Orbit with the left mouse button, pan with the right, zoom with the wheel.
- **Layout:** drag the divider above the Timeline to trade viewport height for timeline and metrics, and the divider left of Details to change its width. Arrow keys move a focused divider; double-click or Enter restores the default. Collapse the Timeline from its tab to keep only the playback controls and scrubber. Sizes are remembered in this browser.
- **Keyboard shortcuts:**

  | Key | Action |
  | --- | --- |
  | Space | play / pause |
  | ← / → | step one sample |
  | Shift + ← / → | step one second |
  | Home / End | lap start / end |
  | `[` / `]` | change speed |
  | P / N | previous / next lap |
  | `,` / `.` | previous / next recorded event |
  | 1–4 | camera presets (Follow is 3 and the default) |
  | F | fit view |
  | R | reset view |
  | ? | help |

- **Export:**
  - current lap as CSV (recorded and computed columns only)
  - session summary JSON (laps, intervals, configurations, warnings, track source)
  - PNG of the 3D view with a provenance caption

  Synthetic exports are prefixed `SYNTHETIC_`.

## Speed and acceleration

Both are computed in the browser from the recorded `Position.x/z` (`src/data/kinematics.ts`):

- **Speed (m/s):** the horizontal (X/Z) speed of the headset, so vertical head bob is excluded. At each sample it is the derivative of a local quadratic least-squares fit of position against the real timestamps, within ±0.25 s. This handles the irregular ~19 Hz sampling and smooths millimetre-level tracking jitter.
- **Acceleration (m/s²):** tangential, meaning the rate of change of that speed, with + for speeding up and − for slowing down. It uses the same fit on speed within ±0.35 s.
- **Gaps and short spans:** nothing is computed across a sample gap. Too few samples gives no value rather than a guess. Near the ends of a gap-free stretch the window is one-sided and the fit falls back to a straight line.
- **What it describes:** the headset, not the body centre of mass. A diagnostic alignment cannot change these values, because it is a rigid transform.

Exports include `derived_speed_xz_mps` and `derived_accel_tangential_mps2` per sample. The session JSON includes the mean, P95 and maximum speed for each lap.

## Data needed for exact replay

| To show exactly | Add to the recording |
| --- | --- |
| Head orientation | Camera rotation as a quaternion per sample (e.g. `HeadRotation.x/y/z/w`), with its frame stated (world, or Points[0]-local) |
| Capsule position | `Target.x/y/z` per sample, inline or as a companion file on the same clock |
| Certainty about the frame | Confirmation that the Corner0 (Points[0]) object had no rotation and unit scale in each session's build. InverseTransformPoint applies both. |
| Floor-referenced height | The floor height in the Corner0 frame. Corner0 sits at world y = 0.72, so y = 0 is not necessarily the floor. |
| Per-flash timing | A per-frame overlay visibility flag. The current `Flashing` column records only manager state changes. |
| Gait | Phone IMU stream with timestamps on the Quest clock (planned) |

## Project layout

```
src/data/v1/      labchase_replay_v1: schema contract, typed table reader, session
                  assembly and validation, event-based overlay timeline, runtime
                  track geometry and centerline collider reconstruction
src/data/import/  format detection, session grouping, ZIP reader, folder/drag-drop input
src/data/         legacy CSV parsing, clock, laps, overlay decoding, capsule alignment,
                  exports (export.ts legacy, exportV1.ts v1)
src/geometry/     coordinates.ts (the ONLY Unity → three.js mapping), quat.ts (Unity
                  quaternion maths), legacy trackConfig.ts, track validation, deviation,
                  illustrative capsule
src/playback/     single playback clock, interpolation, slerp, decimation
src/state/        zustand store, lap models (lapModel.ts legacy, lapModelV1.ts v1)
src/components/   scene/ (R3F; V1Layers, HudV1), timeline/ (LapTapeV1), charts/,
                  panels/ (InspectorV1)
src/demo/         deterministic SYNTHETIC generators (legacy CSV and v1 session)
docs/             REPLAY_V1_FORMAT.md, the v1 data contract and limitations
e2e/              Playwright tests (replay.spec.ts legacy, replay-v1.spec.ts)
fixtures/         synthetic CSVs, v1 session folder, legacy cross-check output
legacy/           original Streamlit prototype, unchanged, plus crosscheck.py
```

## Legacy prototype

The original Streamlit app is kept unchanged in `legacy/`. It needs `numpy<2`
(see MIGRATION_NOTES.md):

```bash
cd legacy
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt "numpy<2"
python test_core.py
python -m streamlit run app.py
```

To regenerate the cross-check reference after changing the synthetic generator:

```bash
npm run fixtures
cd legacy && python crosscheck.py ../fixtures/demo_SYNTHETIC.csv '0,0\n0,14.7\n36.534,14.7\n36.534,0' > ../fixtures/legacy_crosscheck_SYNTHETIC.json
```

See [MIGRATION_NOTES.md](MIGRATION_NOTES.md) for the data contracts, the
behaviours that changed deliberately, and the assumptions that still need
confirmation.
