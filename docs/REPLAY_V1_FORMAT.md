# `labchase_replay_v1`: how Replay Studio reads the four-file Quest export

This document is the data contract the replay implements, and the limits of
what it can show. It was written against the format specification only. No
Unity source or real `labchase_replay_v1` export was available, so everything
was tested on synthetic sessions (`src/demo/syntheticV1.ts`). Check the items
under "To verify with a real export" first when real files arrive.

## Session folder

```text
LabChaseReplay/<session_id>/
  samples.csv               required: the pose time series
  events.csv                optional, strongly recommended: event-accurate timeline
  corners.csv               optional: runtime track corners per lap
  centerline_colliders.csv  optional: walking-centerline colliders per lap
```

### Ways to open a session

| Input | How |
| --- | --- |
| A session folder | **Open folder** (Chrome, Edge, Firefox, Safari) or drag the folder onto the page |
| The four CSVs | **Open files** with several files selected, or drag them in together |
| A ZIP of the folder | **Open files** or drag-and-drop. Stored and deflate entries are read in the browser with `DecompressionStream`. ZIP64 and encrypted archives are rejected with a message. |
| `samples.csv` alone | Loads with reduced functionality, and every missing capability is listed under Validation |
| A legacy Quest CSV | Detected automatically and opened with the original parser |

Nothing is uploaded. Files are parsed in the browser.

Files are identified by their **header**, not their name (`src/data/import/detect.ts`):

| File | Identified by |
| --- | --- |
| `samples.csv` | `schema` + `sample_index` + `head_corner0_x` |
| `events.csv` | `schema` + `event_type` + `event_value` |
| `corners.csv` | `schema` + `corner_index` + `corner0_local_x` |
| `centerline_colliders.csv` | `schema` + `segment_index` + `collider_type` |
| Legacy Quest CSV | `Time` + `Position.x` |

Every file's `schema` must be `labchase_replay_v1`. Files are associated by
`session_id`:

- A file from another session is **ignored**, and a note says so.
- Two sessions in one upload is an error.
- `samples.csv` must contain exactly one `session_id`.
- `session_id` values are never filled in or rewritten. Rows with an empty
  `session_id` are kept and counted in a warning.

### Reading the CSV

`src/data/csv.ts` reads every file (v1, legacy and capsule) with the same rules
as Python's `csv` module:

- `\r\n`, `\n` and a lone `\r` all end a line, even mixed in one file.
- A leading UTF-8 BOM is removed. A UTF-16 BOM selects UTF-16.
- Quotes are standard RFC 4180: quoted fields may hold commas, `""` and
  newlines, as the recorder's `F(string)` writes them.
- Blank lines are skipped. Line numbers in messages are physical lines.
- Numbers in C# `"R"` format, including `1.5E-05`, are read as numbers.

The previous reader (Papa Parse) guessed one line ending for the whole file
from its first megabyte. A file whose header ended differently from its rows
was read as a single row.

Files are read completely before anything is parsed. A failed read, or a read
that returns fewer bytes than the file's size, stops the import and names the
file. A ZIP entry that inflates to the wrong size is treated the same way.

### Import errors

An import stops only when `samples.csv` is unusable. Each stop has a code, a
message naming the file, and console diagnostics. The diagnostics are logged
as `[ReplayEngine import]` and show the bytes, line count, header, data rows,
`session_id` values, schema and any CSV parse error.

| Code | Meaning |
| --- | --- |
| `read-failed` | The browser could not read the file, or a ZIP could not be opened. |
| `incomplete-read` | Fewer bytes were read than the file's size, or the ZIP is truncated. |
| `empty-file` | The file has 0 bytes or only blank lines. |
| `csv-parse` | A quoted field opens and never closes before the last line. |
| `missing-header` | A required column is missing. The message lists the header that was found. |
| `no-data-rows` | There is a header but no data rows, or only one partially written line. This usually means an incomplete copy, for example one taken over USB/MTP before the headset re-indexed the file. |
| `invalid-schema` | No row declares `labchase_replay_v1`. |
| `missing-session-id` | The `session_id` column exists but is empty in every row. |
| `session-mismatch` | `samples.csv` holds more than one session, or the upload contains two sessions. |
| `missing-companion` | There is no `samples.csv`. A missing `events`, `corners` or `colliders` file is only a warning. |
| `duplicate-file` | More than one file of a kind was given for one session. |

A companion file that fails any of these checks is not used. It is listed as
rejected, with the reason, and the session still opens.

## Column contract

`src/data/v1/schema.ts` lists every column with its type.

- **Required columns.** Without these the file cannot be used:
  - samples: `schema, session_id, lap_id, elapsed_s, head_corner0_x/y/z`
  - events: `…, event_type`
  - corners: `…, corner_index, corner0_local_x/y/z`
  - colliders: `…, segment_index, collider_type`
- **Every other listed column is expected.** If one is missing, a warning is
  shown and its values are treated as *unavailable*.
- **Empty numeric cells become `NaN`, never 0.** Non-numeric or non-finite
  text (`NaN`, `Infinity`) is also unavailable, and the affected columns are
  listed.
- **Booleans are tri-state:** `true`, `false`, or unknown when empty. Values
  that aren't lowercase are accepted and reported.
- **Columns outside the contract** are ignored and listed.

## Time

`elapsed_s` is the only clock. Samples, events, lap boundaries, charts and
the scrubber all use it.

- **Lap time** = `elapsed_s − lap start`. Lap start is the earlier of the lap's
  first sample and its `LAP_STARTED` event. The transport shows lap time and
  the session `elapsed_s` side by side.
- **Real timestamps only.** The sampling rate is never assumed to be 50 Hz.
  The effective rate, the median interval and the gaps are all measured.
- **Gaps** are intervals longer than `max(100 ms, 5 × median interval)`.
- **`sample_index` restarts at 0 on every `LAP_STARTED`**, as
  `ReplayRecorder.BeginLap` does. Duplicate samples are found by
  (`lap_id`, `sample_index`), never by `sample_index` alone.
- **Original timestamps are kept.** Rows are re-ordered by `elapsed_s` only
  when the file runs backwards, and that is reported.
- **Events keep their own timestamps.** They are never snapped to samples.

## Laps

- **Segments** are contiguous runs of the same `lap_id` in `samples.csv`.
- **Lap 0** is the pre-lap segment.
- **A segment runs until the next one starts**, so idle time, returning to
  start and application pauses belong to the lap they follow.
- **The lap view ends 1 s after `LAP_ENDED`.** Playback, the timeline and the
  charts stop there, so minutes of idle recording (or a late `SESSION_ENDED`)
  do not compress the lap. The samples after that stay in the session and in
  its exports. A lap without `LAP_ENDED` shows its whole segment.
- **Lap timing** comes from `LAP_STARTED` / `LAP_ENDED`:
  - The start and end times give the active lap duration.
  - The `LAP_ENDED` value gives the status: `completed`, `aborted_manual`,
    `aborted_restart` or `aborted_app_closed`.
  - An unknown value is treated as aborted and reported.
  - A missing `LAP_ENDED` gives the status "no LAP_ENDED event".
- **A `lap_id` that reappears** after a different lap is shown as a separate
  part and reported as an error.

## Coordinates

- **Corner0-relative values are used exactly as recorded.** This applies to
  `head_corner0_*`, `capsule_corner0_*`, `target_face_corner0_*`,
  `corner0_local_*` and `position_corner0_*`. Corner0 is never subtracted again.
- **One conversion to three.js**, in `src/geometry/coordinates.ts`:
  - position `(x, y, z) → (x, y, −z)`
  - quaternion `(x, y, z, w) → (−x, −y, z, w)`

  It is applied to every position, rotation, trajectory, route, collider and
  marker. `src/geometry/quat.test.ts` proves with three.js that
  rotate-then-convert equals convert-then-rotate for arbitrary rotations. It
  also checks known orientations: Unity yaw +90° faces scene +X, and Unity
  pitch + looks down.
- **Euler angles** shown as "derived" use Unity's convention:
  `Quaternion.Euler` order Z → X → Y, yaw 0 = +Z, pitch + = looking down.
- **Frame consistency** is checked on about 2,000 samples:
  `corner0_world pose × head_corner0 ≈ head_world` within 2 cm.

## Overlay state

`src/data/v1/overlay.ts` reconstructs three independent step functions. They
are never interpolated.

| State | Changed by |
| --- | --- |
| enabled | `OVERLAY_SHOW` → 1, `OVERLAY_HIDE` → 0 |
| GameObject active | `OVERLAY_VISIBILITY_TOGGLE`, from the event's `overlay_gameobject_active` snapshot |
| flashing | the snapshot, and `FLASHING_STOPPED` → 0 |

- **Snapshots versus event type.** Each overlay event's snapshot fields are
  applied as observations. The event type then sets the field it governs. If
  a snapshot contradicts its event type, the event type wins and a warning is
  shown.
- **A toggle without a snapshot** flips the previous state and is reported.
- **Initial state** comes from the `SESSION_STARTED` snapshot, else from the
  first sample's snapshot.
- **`PHOTON_COMMAND` snapshots are never applied.** Commands may carry pending
  settings. They appear on the timeline with that caveat.
- **Cross-check against samples.** Every sample snapshot is compared with the
  event-derived state at its time. Samples within
  `max(30 ms, 1.5 × median interval)` of an overlay event are skipped, because
  the order of an event and a sample within one frame is undefined. Any
  disagreement is reported with counts.
- **Without overlay events**, for example samples only, the state is built
  from sample snapshots. It is labelled "sample resolution", and brief flashes
  between samples can be missed.
- **Configurations** are keyed by FOV, aspect, eye, screen and period:
  - The aspect is shown as Tall → Vertical and Wide → Horizontal, and the raw
    value is kept.
  - A lap with more than one configuration lists each with its time span.
    None is promoted to a single label for the whole lap.
- **Timestamps are Unity GameObject state changes, not measured photon onset.**
  A requested FOV does not prove the optical angular coverage. The in-scene
  overlay panel is a marker beside the head, not a calibrated stimulus.

## Track geometry (`corners.csv`)

- **One snapshot per lap**, taken at lap start: four corners with indices
  0–3, using `corner0_local_*` as recorded.
- **Checks, each reported:**
  - fewer or more than four corners
  - duplicate or non-0–3 indices
  - missing coordinates
  - Corner0 not at the origin
  - recorded world corners that differ from `Corner0 pose × local` by more
    than 2 cm
  - Corner0 scale ≠ 1, which means the units are not metres
  - corners that are non-convex or not rectangular (> 3°)
- **A lap without a snapshot** borrows the nearest lap's snapshot, preferring
  later laps. Lap 0 borrows lap 1. It is drawn dashed and labelled "borrowed".
- **Hard-coded corners are never used for a v1 session**, unless the user
  ticks *Show the nominal LabChase layout*. That layout is labelled "nominal ·
  not recorded".
- **A mid-lap move is detected but cannot be corrected.** If Corner0's world
  pose in `samples.csv` moves more than 1 cm or 0.5° from the snapshot while
  the lap runs, the lap is flagged "Track moved mid-lap". The time is marked
  on the timeline. Moves of individual corners within a lap are not recorded
  and cannot be detected.
- **Route direction** is inferred from the signed area of the recorded capsule
  path. Arrows are drawn only when it is known.

## Walking centerline (`centerline_colliders.csv`)

- **Reconstruction.** Each enabled `BoxCollider` is rebuilt in the Corner0
  frame from:
  - `position_corner0` and `rotation_corner0`
  - `box_center` and `box_size`
  - `world_lossy_scale ÷ Corner0 scale`
- **The centerline** is the box's long horizontal axis through its centre.
  This is an explicit assumption about how the lane colliders were built.
- **When a collider is not reconstructed**, it is listed with the reason and
  not drawn:
  - a non-box collider
  - missing fields
  - Corner0 scale that is unknown or non-uniform
  - tilt of more than about 12°
  - a box that is not elongated, so the direction is ambiguous
- **Disabled colliders** are drawn faintly and excluded from deviation.
- **Two distances, labelled separately:**
  - **Distance to the capsule waypoint route**: horizontal distance to the
    corner rectangle. This is *not* necessarily lane deviation.
  - **Horizontal deviation from the walking centerline**: distance to the
    reconstructed collider axes, plus the share of samples inside a lane
    footprint.

  The deviation indicator in 3D uses whichever one is selected.
- **The v1 samples carry no collider-based deviation column**, so none is
  shown as recorded.

## Playback

- **Position** is linear between two samples. **Rotation** is slerped between
  two samples, for both head and capsule.
- **No interpolation across a gap, an untracked sample (`not_tracked`) or a
  missing value.** The pose is held at the last sample. The HUD says so, and
  path lines break there.
- **Derived metrics exclude untracked samples:**
  - headset speed and acceleration
  - head Euler angles
  - head turn rate
  - route and centerline deviation
- **The capsule** is the recorded `capsule_corner0_*` position and quaternion.
  - The simulated capsule is never used for v1.
  - A recorded `CAPSULE_MATERIAL_VISIBILITY` hidden state draws it as a ghost.
- **Avatar.** The head is the recorded headset pose. The body, arms and legs
  are illustrative. Gait phase follows the distance walked, and its amplitude
  follows the derived speed. The ray is **head-forward**, not eye gaze.
- **Scene heights.** The viewport toggle (**Floor** / **Raw heights**)
  changes only where things are drawn. Recorded coordinates, the head pose and
  every metric stay the same.
  - **Floor** (the default) draws the grid, track, walking centerline, collider
    footprints, waypoint ring, markers and the deviation connector on a floor
    under the avatar's feet. The body is built from the recorded head down to
    that floor. The floor is the Corner0 plane (y = 0) when the lap's median
    head height is a plausible standing eye height (1.1–2.1 m). Otherwise it is
    1.6 m below the median head height, and the legend reports it as
    illustrative, for example "Floor 1.03 m below Corner0".
  - **Raw heights** is the debug view. The grid is on the Corner0 plane. Track
    corners, the collider centerline and the capsule start are drawn at their
    recorded heights. The body hangs from the head at the lap's body height.
- **Viewport labels.** Corner name labels are off by default. The tag button
  on the viewport toolbar turns them on, and they never show coordinates,
  which are listed in the Details tab. The overlay marker beside the head has
  no caption, because the HUD already shows the overlay configuration and
  state.
- **No warning banners over the 3D view.** Notices such as track moved
  mid-lap, borrowed or nominal track, overlay from samples only, synthetic
  data or simulated capsule appear in the top bar, the Details tab and the
  Validation panel instead.

## What each view shows

| Shown | Status |
| --- | --- |
| Head position, head quaternion, tracking state | **Recorded** |
| Capsule position, rotation, measured and commanded speed, waypoint index | **Recorded** |
| Head–capsule distance, target-relative yaw and pitch | **Recorded** (Unity-computed) |
| Track corners, capsule start | **Recorded** snapshot at lap start, or **borrowed** / **nominal** with a label |
| Walking centerline | **Reconstructed** from recorded collider metadata |
| Overlay enabled / GameObject active / flashing | **Recorded** events, as discrete steps |
| Headset speed, acceleration, head Euler angles, turn rate | **Derived** |
| Route distance, centerline deviation, inside-lane share | **Computed** |
| Route direction | **Inferred** from the recorded capsule path |
| Body, gait, overlay panel | **Illustrative** / marker |

## Exports (v1)

- **Lap CSV.** Recorded columns keep their v1 names. App-computed columns are
  prefixed `derived_`. Overlay columns are the event-derived state at each
  sample.
- **Session JSON.** Contains:
  - files and time base
  - overlay source and cross-check
  - configurations
  - per lap: status, geometry provenance, track moves, overlay segments and
    derived statistics
  - all validation messages
- **PNG.** Includes a provenance caption.

## To verify with a real export

1. **Header names and value spellings**: `tracking_state`, `overlay_aspect`,
   `overlay_screen`, and the `LAP_ENDED` values.
2. **`capsule_waypoint_index`.** The replay assumes it indexes the same list
   as `corner_index` (used for the active-waypoint ring).
3. **Event snapshot timing.** Overlay events are assumed to carry the state
   *after* the change.
4. **Lane colliders** are assumed to be elongated `BoxCollider`s whose long
   axis is the intended centerline.
5. **Corner0 scale.** Whether it is 1 in all builds.
6. **The floor.** No floor height is recorded. In the floor view it is
   estimated as described under *Scene heights*; the raw view shows the
   Corner0 plane.
7. **`CAPSULE_MATERIAL_VISIBILITY` values.** These are read as
   true/visible/shown/on/1 and false/hidden/invisible/off/0.
