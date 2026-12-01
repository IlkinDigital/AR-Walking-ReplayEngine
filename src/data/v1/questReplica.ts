/**
 * Test helper: writes labchase_replay_v1 files the way the Quest recorder
 * (LabChase/Assets/Scripts/ReplayRecorder.cs) does. Column order, the CSV
 * quoting rule, C# "R" number formatting (e.g. "1.5E-05") and
 * StreamWriter.WriteLine endings are reproduced. The values are SYNTHETIC.
 *
 * Imports carry explicit .ts extensions so plain Node can run it.
 */

export const QUEST_HEADERS = {
  samples:
    'schema,session_id,lap_id,sample_index,elapsed_s,utc_iso,unity_frame,sample_dt_s,lap_running,tracking_state,' +
    'head_world_x,head_world_y,head_world_z,head_world_qx,head_world_qy,head_world_qz,head_world_qw,' +
    'head_corner0_x,head_corner0_y,head_corner0_z,head_corner0_qx,head_corner0_qy,head_corner0_qz,head_corner0_qw,' +
    'capsule_world_x,capsule_world_y,capsule_world_z,capsule_world_qx,capsule_world_qy,capsule_world_qz,capsule_world_qw,' +
    'capsule_corner0_x,capsule_corner0_y,capsule_corner0_z,capsule_corner0_qx,capsule_corner0_qy,capsule_corner0_qz,capsule_corner0_qw,' +
    'corner0_world_x,corner0_world_y,corner0_world_z,corner0_world_qx,corner0_world_qy,corner0_world_qz,corner0_world_qw,' +
    'corner0_world_scale_x,corner0_world_scale_y,corner0_world_scale_z,' +
    'capsule_measured_speed_mps,capsule_commanded_speed_mps,capsule_waypoint_index,capsule_returning_to_start,' +
    'target_face_world_x,target_face_world_y,target_face_world_z,' +
    'target_face_corner0_x,target_face_corner0_y,target_face_corner0_z,' +
    'head_capsule_distance_m,target_relative_yaw_deg,target_relative_pitch_deg,' +
    'overlay_enabled,overlay_gameobject_active,overlay_flashing,overlay_fov,overlay_aspect,overlay_eye,overlay_screen,overlay_flash_period_s',
  events:
    'schema,session_id,lap_id,elapsed_s,utc_iso,unity_frame,event_type,event_value,details,' +
    'overlay_enabled,overlay_gameobject_active,overlay_flashing,overlay_fov,overlay_aspect,overlay_eye,overlay_screen,overlay_flash_period_s',
  corners:
    'schema,session_id,lap_id,elapsed_s,utc_iso,corner_index,corner_name,' +
    'corner0_local_x,corner0_local_y,corner0_local_z,' +
    'world_x,world_y,world_z,corner0_world_x,corner0_world_y,corner0_world_z,' +
    'corner0_world_qx,corner0_world_qy,corner0_world_qz,corner0_world_qw,' +
    'corner0_world_scale_x,corner0_world_scale_y,corner0_world_scale_z,' +
    'capsule_start_corner0_x,capsule_start_corner0_y,capsule_start_corner0_z',
  colliders:
    'schema,session_id,lap_id,elapsed_s,utc_iso,segment_index,name,collider_type,enabled,' +
    'position_corner0_x,position_corner0_y,position_corner0_z,' +
    'rotation_corner0_qx,rotation_corner0_qy,rotation_corner0_qz,rotation_corner0_qw,' +
    'world_lossy_scale_x,world_lossy_scale_y,world_lossy_scale_z,' +
    'box_center_x,box_center_y,box_center_z,box_size_x,box_size_y,box_size_z',
} as const

/** C# double.ToString("R", InvariantCulture): shortest round-trip, "E-05" exponents below 1e-4. */
export function csR(v: number): string {
  if (!Number.isFinite(v)) return ''
  if (v === 0) return Object.is(v, -0) ? '-0' : '0'
  const a = Math.abs(v)
  if (a >= 1e-4 && a < 1e15) return String(v)
  const [m, e] = v.toExponential().split('e') as [string, string]
  const exp = Number(e)
  return `${m}E${exp < 0 ? '-' : '+'}${String(Math.abs(exp)).padStart(2, '0')}`
}

/**
 * C# float.ToString("R"): up to 9 significant digits of the float32 value.
 * Approximation of the shortest round-trip form; good enough for file shape.
 */
export const f32 = (v: number) => (Number.isFinite(v) && !Number.isInteger(v) ? Number(Math.fround(v).toPrecision(9)) : v)

/** ReplayRecorder.F(string): quote only when the value holds , " CR or LF. */
function cell(v: string | number | boolean): string {
  const s = typeof v === 'number' ? csR(v) : typeof v === 'boolean' ? (v ? 'true' : 'false') : v
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}
const line = (vals: (string | number | boolean)[]) => vals.map(cell).join(',')

interface OverlayState {
  enabled: boolean
  active: boolean
  flashing: boolean
}

/** Sample columns that carry tracking noise (positions, target face, distance, angles). */
const JITTERED = new Set([10, 11, 12, 17, 18, 19, 24, 25, 26, 31, 32, 33, 52, 53, 54, 55, 56, 57, 58, 59, 60])

export interface QuestReplica {
  sessionId: string
  samples: string
  events: string
  corners: string
  colliders: string
}

export interface QuestReplicaOptions {
  sessionId?: string
  laps?: number
  /** Total sample rows (spread evenly over the laps). */
  samples?: number
  /** Head height above Corner0 (default 1.62: Corner0 on the floor). */
  headY?: number
  /** StreamWriter.WriteLine ending: "\n" on Quest/Android, "\r\n" in the Windows editor. */
  newline?: string
}

/**
 * Four-file session shaped like a real Quest recording: a lap_id 0
 * SESSION_STARTED event, `laps` laps each with 4 corners and 4 box colliders,
 * ~50 Hz samples on a rectangular walk, a flashing overlay on even laps
 * (OVERLAY_SHOW, OVERLAY_VISIBILITY_TOGGLE, FLASHING_STOPPED, OVERLAY_HIDE),
 * lap 3 aborted, and a SESSION_ENDED. sample_index restarts at 0 every lap.
 */
export function questReplica(opts: QuestReplicaOptions = {}): QuestReplica {
  const sid = opts.sessionId ?? 'LabChase_2026-12-01_02-25-21_UTC_164f118d'
  const laps = opts.laps ?? 4
  const total = opts.samples ?? 15272
  const nl = opts.newline ?? '\n'
  const HY = opts.headY ?? 1.62
  const S = 'labchase_replay_v1'
  const W = 36.534, D = 14.7
  const per = Math.floor(total / laps)
  const utc = (t: number) => new Date(Date.UTC(2026, 11, 1, 2, 25, 21) + t * 1000).toISOString().replace('Z', '0000Z')
  const ovCols = (st: OverlayState): (string | number | boolean)[] => {
    const on = st.enabled
    return [on, st.active, st.flashing, on ? '30' : '70', on ? 'Horizontal' : 'Square', on ? 'Binocular' : 'Monocular', on ? 'BSOD' : 'None', 0.5]
  }
  const samples: string[] = [QUEST_HEADERS.samples]
  const corners: string[] = [QUEST_HEADERS.corners]
  const colliders: string[] = [QUEST_HEADERS.colliders]
  type Ev = { lap: number; t: number; type: string; value: string; details: string; st: OverlayState }
  const evs: Ev[] = []
  const OFF: OverlayState = { enabled: false, active: false, flashing: false }
  let frame = 1200
  evs.push({ lap: 0, t: 0.0123, type: 'SESSION_STARTED', value: '', details: 'device=Oculus Quest 3;unity=6000.0.32f1;app_version=1.4;bundle=com.lab.labchase;requested_sample_hz=50;record_idle=False;output=/storage/emulated/0/Android/data/com.lab.labchase/files/LabChaseReplay/' + sid, st: OFF })
  const perim = 2 * (W + D)
  const lapSpan = (per - 1) * 0.0206
  let t = 21.5521477
  for (let lap = 1; lap <= laps; lap++) {
    const lapStart = t
    const geomT = t - 0.0001
    const cs = [[0, 0, 0], [0, 0, D], [W, 0, D], [W, 0, 0]] as const
    cs.forEach(([x, y, z], i) => corners.push(line([S, sid, lap, geomT, utc(geomT), i, `Corner${i}`, x, y, z, x + 1.25, y, z - 0.5, 1.25, 0, -0.5, 0, 0, 0, 1, 1, 1, 1, 2.4384, 1.1, 0])))
    const segs = [[W / 2, 0.75, 0.6, W - 1.2], [W - 0.6, 0.75, D / 2, D - 1.2], [W / 2, 0.75, D - 0.6, W - 1.2], [0.6, 0.75, D / 2, D - 1.2]] as const
    segs.forEach(([x, y, z, len], i) => {
      const along = i % 2 === 0
      colliders.push(line([S, sid, lap, geomT, utc(geomT), i, `CenterLine${i}`, 'BoxCollider', true, x, y, z, 0, along ? 0.7071068 : 0, 0, along ? 0.7071068 : 1, 1, 1, 1, 0, 0, 0, 0.2, 0.05, len]))
    })
    evs.push({ lap, t: lapStart, type: 'LAP_STARTED', value: String(lap), details: 'actual_runtime_geometry_captured', st: OFF })
    // Even laps flash: OVERLAY_SHOW, GameObject toggles every 0.5 s for 10 s, FLASHING_STOPPED, OVERLAY_HIDE.
    const flash = lap % 2 === 0
    const show = lapStart + 2, stop = show + 10, hide = stop + 5
    const stateAt = (x: number): OverlayState => {
      if (!flash || x < show || x >= hide) return OFF
      if (x >= stop) return { enabled: true, active: true, flashing: false }
      return { enabled: true, active: Math.floor((x - show) / 0.5) % 2 === 0, flashing: true }
    }
    if (flash) {
      evs.push({ lap, t: show, type: 'OVERLAY_SHOW', value: 'DisplayObjectManager', details: 'overlay_state_changed', st: stateAt(show) })
      for (let k = 1; k < 20; k++) evs.push({ lap, t: show + k * 0.5, type: 'OVERLAY_VISIBILITY_TOGGLE', value: 'DisplayObjectManager', details: 'overlay_state_changed', st: stateAt(show + k * 0.5) })
      evs.push({ lap, t: stop, type: 'FLASHING_STOPPED', value: 'DisplayObjectManager', details: 'overlay_state_changed', st: stateAt(stop) })
      evs.push({ lap, t: hide, type: 'OVERLAY_HIDE', value: 'DisplayObjectManager', details: 'overlay_state_changed', st: OFF })
    }
    let prev = Number.NaN
    for (let k = 0; k < per; k++) {
      const s = ((k / per) * perim) % perim
      let [hx, hz] = s < W ? [s, 0.6] : s < W + D ? [W - 0.6, s - W] : s < 2 * W + D ? [W - (s - W - D), D - 0.6] : [0.6, D - (s - 2 * W - D)]
      // Head-tracking jitter, so values carry float32 precision like a real recording.
      const j = Math.sin(k * 12.9898 + lap) * 0.004
      hx += j
      const yawQ = Math.sin(k / 200) * 0.05 + j
      const qw = Math.sqrt(1 - yawQ * yawQ)
      samples.push(line(([
        S, sid, lap, k, t, utc(t), frame, Number.isNaN(prev) ? Number.NaN : t - prev, true, k % 997 === 500 ? 'not_tracked' : 'tracked',
        hx + 1.25, HY, hz - 0.5, 0, yawQ, 0, qw,
        hx, HY, hz, 0, yawQ, 0, qw,
        hx + 3.25, 1.1, hz - 0.5, 0, 0.7071068, 0, 0.7071068,
        hx + 2, 1.1, hz, 0, 0.7071068, 0, 0.7071068,
        1.25, 0, -0.5, 0, 0, 0, 1, 1, 1, 1,
        k ? 1.4999 + 1e-6 * Math.sin(k) : Number.NaN, 1.5, (k * 4 / per) | 0, false,
        hx + 3.25, 1.1, hz - 0.3, hx + 2, 1.1, hz + 0.2,
        2.01, 3.2e-5 * Math.cos(k), -12.5,
        ...ovCols(stateAt(t)),
      ] as (string | number | boolean)[]).map((v, i) => (typeof v !== 'number' || i === 4 || i === 7 || i === 48 ? v : f32(JITTERED.has(i) ? v + j * (0.3 + (i % 7) * 0.1) : v)))))
      prev = t
      t += 0.02 + ((k * 7919) % 13) * 1e-4
      frame += k % 5 === 0 ? 2 : 1
    }
    evs.push({ lap, t: prev, type: 'LAP_ENDED', value: lap === 3 ? 'aborted_manual' : 'completed', details: 'completed_or_aborted', st: OFF })
    // Capsule material visibility flips inside the lap.
    const flips = Math.floor((197 - 2 - laps * 2 - Math.floor(laps / 2) * 22) / laps)
    for (let k = 1; k <= flips; k++) evs.push({ lap, t: lapStart + (k / (flips + 1)) * lapSpan + 0.003, type: 'CAPSULE_MATERIAL_VISIBILITY', value: k % 2 ? 'transparent' : 'visible', details: 'raycast_based_material_state', st: stateAt(lapStart + (k / (flips + 1)) * lapSpan + 0.003) })
    t += 8
  }
  evs.push({ lap: laps, t: t - 7, type: 'SESSION_ENDED', value: '', details: '', st: OFF })
  evs.sort((x, y) => x.t - y.t)
  const events: string[] = [QUEST_HEADERS.events, ...evs.map((e) => line([S, sid, e.lap, e.t, utc(e.t), (frame = frame + 1), e.type, e.value, e.details, ...ovCols(e.st)]))]
  const join = (rows: string[]) => rows.join(nl) + nl
  return { sessionId: sid, samples: join(samples), events: join(events), corners: join(corners), colliders: join(colliders) }
}
