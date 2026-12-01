/**
 * Deterministic SYNTHETIC labchase_replay_v1 session (all four files).
 *
 * It is not real data. It exists to demo the replay and to exercise the
 * importer: irregular ~50 Hz sampling driven by a 72 Hz frame clock, a pre-lap
 * segment, a control lap, an overlay lap with flashing and a second
 * configuration, an aborted lap on a moved, rotated and resized track that is
 * nudged mid-lap, a tracking loss, a sample gap, an application pause, a
 * PHOTON_COMMAND carrying pending settings, and a non-box collider.
 *
 * Every world value is generated consistently from the Corner0 pose, so the
 * frame-consistency checks pass.
 *
 * Imports carry explicit .ts extensions so `npm run fixtures` can run it with
 * plain Node.
 */
import { CORNER_COLUMNS, COLLIDER_COLUMNS, EVENT_COLUMNS, SAMPLE_COLUMNS, SCHEMA_V1 } from '../data/v1/schema.ts'
import { fromEulerDeg, inverseTransformPoint, lookRotation, mul, conjugate, rotate, transformPoint, type Pose, type Quat, type Vec3 } from '../geometry/quat.ts'

export interface SyntheticV1 {
  sessionId: string
  folder: string
  samples: string
  events: string
  corners: string
  colliders: string
}

export interface SyntheticV1Options {
  /** Capsule cruise speed scale (1 = ~1.5 m/s). */
  speed?: number
  /** Unity frame rate driving the 50 Hz sampler. */
  frameHz?: number
  /** Number of capsule laps (1–3). */
  laps?: number
}

function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const f = (v: number, d = 5) => (Number.isFinite(v) ? Number(v.toFixed(d)).toString() : '')
const b = (v: boolean | null) => (v === null ? '' : v ? 'true' : 'false')

interface TrackDef {
  w: number
  d: number
  pose: Pose
}

interface OverlayCfg {
  fov: number
  aspect: 'Square' | 'Tall' | 'Wide'
  eye: 'Monocular' | 'Binocular'
  screen: 'White' | 'BSOD' | 'None'
  period: number
}

interface OverlayEpisode {
  /** Lap-relative seconds after LAP_STARTED. */
  at: number
  duration: number
  cfg: OverlayCfg
  flashing: boolean
}

interface LapPlan {
  lapId: number
  track: TrackDef
  speeds: [number, number, number, number]
  overlay: OverlayEpisode[]
  /** Fraction of the circuit after which the lap is aborted (manual). */
  abortAt?: number
  /** Lap-relative seconds when the operator nudges the track, and by how much (world). */
  nudge?: { at: number; dx: number; dz: number }
  trackingLoss?: { at: number; duration: number }
  gap?: { at: number; duration: number }
}

const CAPSULE_Y = 1.1
const HEAD_Y = 1.66
const START_OFFSET = 2.4384
const LANE_INSET = 0.6

export function generateSyntheticV1(opts: SyntheticV1Options = {}): SyntheticV1 {
  const speedK = opts.speed ?? 1
  const frameHz = opts.frameHz ?? 72
  const nLaps = Math.max(1, Math.min(3, opts.laps ?? 3))
  const rand = rng(20261120)
  const sessionId = 'SYNTHETIC_2026-11-20_P07'

  const baseTrack: TrackDef = { w: 36.534, d: 14.7, pose: { position: [-3.864, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } }
  const movedTrack: TrackDef = { w: 30, d: 12, pose: { position: [4.2, 0, -2.5], rotation: fromEulerDeg(0, 30, 0), scale: [1, 1, 1] } }
  const bsod30Wide: OverlayCfg = { fov: 30, aspect: 'Wide', eye: 'Binocular', screen: 'BSOD', period: 0.5 }
  const white70Square: OverlayCfg = { fov: 70, aspect: 'Square', eye: 'Monocular', screen: 'White', period: 0.25 }
  const bsod80Tall: OverlayCfg = { fov: 80, aspect: 'Tall', eye: 'Binocular', screen: 'BSOD', period: 0.25 }

  const allPlans: LapPlan[] = [
    { lapId: 1, track: baseTrack, speeds: [1.4, 1.7, 1.3, 1.6], overlay: [], trackingLoss: { at: 21, duration: 0.6 } },
    {
      lapId: 2,
      track: baseTrack,
      speeds: [1.6, 1.3, 1.8, 1.4],
      overlay: [
        { at: 9, duration: 9, cfg: bsod30Wide, flashing: true },
        { at: 38, duration: 6, cfg: white70Square, flashing: false },
      ],
      gap: { at: 30, duration: 0.42 },
    },
    { lapId: 3, track: movedTrack, speeds: [1.5, 1.5, 1.5, 1.5], overlay: [{ at: 6, duration: 30, cfg: bsod80Tall, flashing: true }], abortAt: 0.62, nudge: { at: 14, dx: 0.25, dz: -0.15 } },
  ]
  const plans = allPlans.slice(0, nLaps)

  /* ---------- build a continuous script ---------- */
  type Seg = { a: Vec3; b: Vec3; t0: number; t1: number; wp: number; speed: number; returning: boolean }
  interface LapRun {
    plan: LapPlan
    tStart: number
    tEnd: number
    segs: Seg[]
    endValue: 'completed' | 'aborted_manual'
    tIdleEnd: number
  }
  const corners = (tr: TrackDef): Vec3[] => [
    [0, 0, 0],
    [0, 0, tr.d],
    [tr.w, 0, tr.d],
    [tr.w, 0, 0],
  ]
  const runs: LapRun[] = []
  let t = 4.0 // pre-lap: 4 s standing at the start
  const pauseAt = { t: Number.NaN, duration: 2.2 }
  for (const plan of plans) {
    const c = corners(plan.track)
    const start: Vec3 = [START_OFFSET, CAPSULE_Y, 0]
    const at = (p: Vec3): Vec3 => [p[0], CAPSULE_Y, p[2]]
    // Counter-clockwise from above: start → C3 → C2 → C1 → C0, then back to start.
    const legs: [Vec3, Vec3, number][] = [
      [start, at(c[3]!), 3],
      [at(c[3]!), at(c[2]!), 2],
      [at(c[2]!), at(c[1]!), 1],
      [at(c[1]!), at(c[0]!), 0],
    ]
    const segs: Seg[] = []
    let tt = t
    const total = legs.reduce((s, [a, bb]) => s + Math.hypot(bb[0] - a[0], bb[2] - a[2]), 0)
    const abortDist = plan.abortAt !== undefined ? plan.abortAt * total : Infinity
    let travelled = 0
    let aborted = false
    legs.forEach(([a, bb, wp], k) => {
      if (aborted) return
      const sp = plan.speeds[k]! * speedK
      let len = Math.hypot(bb[0] - a[0], bb[2] - a[2])
      let end = bb
      if (travelled + len > abortDist) {
        const keep = abortDist - travelled
        end = [a[0] + ((bb[0] - a[0]) * keep) / len, CAPSULE_Y, a[2] + ((bb[2] - a[2]) * keep) / len]
        len = keep
        aborted = true
      }
      segs.push({ a, b: end, t0: tt, t1: tt + len / sp, wp, speed: plan.speeds[k]!, returning: false })
      tt += len / sp
      travelled += len
    })
    const tEnd = tt
    let tIdleEnd = tEnd + 3
    if (!aborted) {
      // Return to the offset start position with waypoint -1.
      const ret = 1.2 * speedK
      segs.push({ a: at(c[0]!), b: start, t0: tEnd, t1: tEnd + START_OFFSET / ret, wp: -1, speed: 1.2, returning: true })
      tIdleEnd = tEnd + START_OFFSET / ret + 3
    }
    runs.push({ plan, tStart: t, tEnd, segs, endValue: aborted ? 'aborted_manual' : 'completed', tIdleEnd })
    t = tIdleEnd
    if (plan.lapId === 2 && nLaps > 2) {
      pauseAt.t = t - 1.5
      t += pauseAt.duration
    }
  }
  const sessionEnd = t

  const runAt = (time: number): LapRun | null => {
    let r: LapRun | null = null
    for (const x of runs) if (time >= x.tStart) r = x
    return r
  }

  /** Corner0 world pose at a time (the lap 3 track is nudged mid-lap). */
  const poseAt = (time: number): Pose => {
    const r = runAt(time)
    if (!r) return baseTrack.pose
    const p = r.plan.track.pose
    if (r.plan.nudge && time >= r.tStart + r.plan.nudge.at) {
      return { ...p, position: [p.position[0] + r.plan.nudge.dx, p.position[1], p.position[2] + r.plan.nudge.dz] }
    }
    return p
  }

  const capsuleAt = (time: number): { p: Vec3; wp: number; returning: boolean; commanded: number; dir: Vec3; lapId: number; running: boolean } => {
    const r = runAt(time)
    if (!r) return { p: [START_OFFSET, CAPSULE_Y, 0], wp: 3, returning: false, commanded: 1.4, dir: [1, 0, 0], lapId: 0, running: false }
    const lapId = r.plan.lapId
    for (const s of r.segs) {
      if (time >= s.t0 && time < s.t1) {
        const u = (time - s.t0) / (s.t1 - s.t0)
        const dir = norm([s.b[0] - s.a[0], 0, s.b[2] - s.a[2]])
        return { p: lerp3(s.a, s.b, u), wp: s.wp, returning: s.returning, commanded: s.speed, dir, lapId, running: !s.returning }
      }
    }
    const last = r.segs[r.segs.length - 1]!
    const dir = norm([last.b[0] - last.a[0], 0, last.b[2] - last.a[2]])
    return { p: last.b, wp: last.returning ? -1 : last.wp, returning: false, commanded: last.speed, dir, lapId, running: false }
  }

  // The participant: trails the capsule along its path by a lagged time, with
  // a slow lateral wander and a step-frequency head bob.
  const headAt = (time: number) => {
    const r = runAt(time)
    const lag = 1.9
    const cap = capsuleAt(Math.max(r ? r.tStart - 0.5 : 0, time - lag))
    // Always trails the (lagged) capsule: before a lap the capsule waits at its
    // start, so the participant stands beside it and there is no jump at lap start.
    const side: Vec3 = [-cap.dir[2], 0, cap.dir[0]] // left of travel in Unity (inside of a CCW loop)
    const wander = 0.28 * Math.sin(time * 0.37) + 0.12 * Math.sin(time * 1.31 + 1)
    const p: Vec3 = [cap.p[0] + side[0] * (0.35 + wander), HEAD_Y, cap.p[2] + side[2] * (0.35 + wander)]
    const bob = 0.022 * Math.sin(time * 2 * Math.PI * 1.85)
    p[1] += bob
    return p
  }

  /* ---------- events ---------- */
  type Snap = { enabled: boolean; active: boolean; flashing: boolean; cfg: OverlayCfg | null }
  interface Ev {
    t: number
    lapId: number
    type: string
    value: string
    details: string
    snap: Snap
  }
  const events: Ev[] = []
  const overlayChanges: { t: number; snap: Snap }[] = []
  let ov: Snap = { enabled: false, active: false, flashing: false, cfg: null }
  const push = (time: number, lapId: number, type: string, value = '', details = '', snap: Snap = ov) => events.push({ t: time, lapId, type, value, details, snap: { ...snap } })
  const setOv = (time: number, s: Snap) => {
    ov = s
    overlayChanges.push({ t: time, snap: { ...s } })
  }
  push(0.05, 0, 'SESSION_STARTED', '', 'synthetic generator')
  for (const r of runs) {
    const id = r.plan.lapId
    push(r.tStart, id, 'LAP_STARTED', '', `speeds=${r.plan.speeds.join('/')}`)
    push(r.tStart + 0.001, id, 'CAPSULE_MATERIAL_VISIBILITY', 'visible')
    for (const e of r.plan.overlay) {
      const a = r.tStart + e.at
      const end = Math.min(a + e.duration, r.tEnd)
      const cfgText = `fov=${e.cfg.fov};aspect=${e.cfg.aspect};eye=${e.cfg.eye};screen=${e.cfg.screen};period=${e.cfg.period}`
      // Operator command arrives first: its snapshot carries the PENDING settings.
      push(a - 1.7, id, 'PHOTON_COMMAND', 'ShowOverlay', cfgText, { ...ov, cfg: e.cfg })
      setOv(a, { enabled: true, active: true, flashing: e.flashing, cfg: e.cfg })
      push(a, id, 'OVERLAY_SHOW', '', cfgText)
      if (e.flashing) {
        let active = true
        for (let tt = a + e.cfg.period; tt < end - 1e-6; tt += e.cfg.period) {
          active = !active
          setOv(tt, { ...ov, active })
          push(tt, id, 'OVERLAY_VISIBILITY_TOGGLE', active ? 'active' : 'inactive')
        }
        setOv(end, { ...ov, flashing: false })
        push(end, id, 'FLASHING_STOPPED')
      }
      setOv(end + 1e-4, { ...ov, enabled: false, active: false, flashing: false })
      push(end + 1e-4, id, 'OVERLAY_HIDE')
    }
    push(r.tEnd, id, 'LAP_ENDED', r.endValue)
  }
  if (Number.isFinite(pauseAt.t)) {
    push(pauseAt.t, 2, 'APPLICATION_PAUSED')
    push(pauseAt.t + pauseAt.duration, 2, 'APPLICATION_RESUMED')
  }
  push(sessionEnd, runs[runs.length - 1]!.plan.lapId, 'SESSION_ENDED')
  events.sort((x, y) => x.t - y.t)
  overlayChanges.sort((x, y) => x.t - y.t)
  const ovAt = (time: number): Snap => {
    let s: Snap = { enabled: false, active: false, flashing: false, cfg: null }
    for (const c of overlayChanges) {
      if (c.t <= time) s = c.snap
      else break
    }
    return s
  }

  /* ---------- samples: 50 Hz requested, delivered on a 72 Hz frame clock ---------- */
  const sampleCols = Object.keys(SAMPLE_COLUMNS)
  const lines: string[] = [sampleCols.join(',')]
  const t0Utc = Date.UTC(2026, 10, 20, 14, 3, 12)
  const utc = (time: number) => new Date(t0Utc + time * 1000).toISOString()
  let next = 0
  let prevSampleT = Number.NaN
  let prevCap: Vec3 | null = null
  let sampleIndex = 0
  let sampleLap = -1
  let frozenHead: { p: Vec3; q: Quat } | null = null
  const frameDt = 1 / frameHz
  for (let frame = 0; frame * frameDt <= sessionEnd; frame++) {
    const time = frame * frameDt + (rand() - 0.5) * 0.0015
    if (time < next) continue
    next += 0.02
    while (next <= time) next += 0.02
    if (Number.isFinite(pauseAt.t) && time > pauseAt.t && time < pauseAt.t + pauseAt.duration) continue
    const r = runAt(time)
    const lapId = r ? r.plan.lapId : 0
    // The Quest recorder restarts sample_index at 0 on every LAP_STARTED.
    if (lapId !== sampleLap) {
      sampleLap = lapId
      sampleIndex = 0
    }
    if (r?.plan.gap && time > r.tStart + r.plan.gap.at && time < r.tStart + r.plan.gap.at + r.plan.gap.duration) continue

    const pose = poseAt(time)
    const cap = capsuleAt(time)
    // Capsule is a child of the track: its Corner0-relative pose is the script value.
    const capLocal = cap.p
    const capRotLocal = lookRotation(cap.dir)
    // The participant walks in WORLD space relative to the lap-start track pose.
    const truePose = r ? r.plan.track.pose : baseTrack.pose
    const headWorldTrue = transformPoint(truePose, headAt(time))
    let headLocal = inverseTransformPoint(pose, headWorldTrue)
    const tf: Vec3 = [capLocal[0], capLocal[1] + 0.22, capLocal[2]]
    const toTarget: Vec3 = [tf[0] - headLocal[0], tf[1] - headLocal[1], tf[2] - headLocal[2]]
    const snap = ovAt(time)
    // Head: looks at the target face with noise; glances away while a flashing overlay is up.
    const away = snap.enabled && snap.flashing ? 22 * Math.sin(time * 1.7) : 0
    const look = lookRotation(toTarget)
    // Noise is applied in the head's own frame (pitch about its local X, etc.).
    let headQ = mul(look, fromEulerDeg(3 * Math.sin(time * 0.9) + (rand() - 0.5) * 1.2, away + 6 * Math.sin(time * 0.53) + (rand() - 0.5) * 1.5, 2.5 * Math.sin(time * 0.71)))
    const tracking = r?.plan.trackingLoss && time > r.tStart + r.plan.trackingLoss.at && time < r.tStart + r.plan.trackingLoss.at + r.plan.trackingLoss.duration ? 'not_tracked' : 'tracked'
    if (tracking === 'not_tracked') {
      // Quest holds the last pose while tracking is lost.
      frozenHead ??= { p: headLocal, q: headQ }
      headLocal = frozenHead.p
      headQ = frozenHead.q
    } else frozenHead = null

    const headWorld = transformPoint(pose, headLocal)
    const headQWorld = mul(pose.rotation, headQ)
    const capWorld = transformPoint(pose, capLocal)
    const capQWorld = mul(pose.rotation, capRotLocal)
    const tfWorld = transformPoint(pose, tf)
    const dt = Number.isFinite(prevSampleT) ? time - prevSampleT : Number.NaN
    const measured = prevCap && dt > 0 ? Math.hypot(capLocal[0] - prevCap[0], capLocal[1] - prevCap[1], capLocal[2] - prevCap[2]) / dt : Number.NaN
    prevSampleT = time
    prevCap = capLocal
    const inHead = rotate(conjugate(headQ), [tf[0] - headLocal[0], tf[1] - headLocal[1], tf[2] - headLocal[2]])
    const relYaw = (Math.atan2(inHead[0], inHead[2]) * 180) / Math.PI
    const relPitch = (Math.atan2(-inHead[1], Math.hypot(inHead[0], inHead[2])) * 180) / Math.PI
    const cfg = snap.cfg
    const row: Record<string, string> = {
      schema: SCHEMA_V1,
      session_id: sessionId,
      lap_id: String(lapId),
      sample_index: String(sampleIndex++),
      elapsed_s: f(time, 6),
      utc_iso: utc(time),
      unity_frame: String(frame),
      sample_dt_s: f(dt, 6),
      lap_running: b(cap.running && cap.lapId === lapId && time < (r?.tEnd ?? 0)),
      tracking_state: tracking,
      ...v3('head_world', headWorld),
      ...q4('head_world', headQWorld),
      ...v3('head_corner0', headLocal),
      ...q4('head_corner0', headQ),
      ...v3('capsule_world', capWorld),
      ...q4('capsule_world', capQWorld),
      ...v3('capsule_corner0', capLocal),
      ...q4('capsule_corner0', capRotLocal),
      ...v3('corner0_world', pose.position),
      ...q4('corner0_world', pose.rotation),
      corner0_world_scale_x: f(pose.scale[0]),
      corner0_world_scale_y: f(pose.scale[1]),
      corner0_world_scale_z: f(pose.scale[2]),
      capsule_measured_speed_mps: f(measured, 4),
      capsule_commanded_speed_mps: f(cap.commanded, 3),
      capsule_waypoint_index: String(cap.wp),
      capsule_returning_to_start: b(cap.returning),
      ...v3('target_face_world', tfWorld),
      ...v3('target_face_corner0', tf),
      head_capsule_distance_m: f(Math.hypot(capLocal[0] - headLocal[0], capLocal[1] - headLocal[1], capLocal[2] - headLocal[2]), 4),
      target_relative_yaw_deg: f(relYaw, 3),
      target_relative_pitch_deg: f(relPitch, 3),
      overlay_enabled: b(snap.enabled),
      overlay_gameobject_active: b(snap.active),
      overlay_flashing: b(snap.flashing),
      overlay_fov: cfg ? String(cfg.fov) : '',
      overlay_aspect: cfg?.aspect ?? '',
      overlay_eye: cfg?.eye ?? '',
      overlay_screen: cfg?.screen ?? 'None',
      overlay_flash_period_s: cfg ? f(cfg.period, 3) : '',
    }
    lines.push(sampleCols.map((c) => row[c] ?? '').join(','))
  }

  /* ---------- events.csv ---------- */
  const evCols = Object.keys(EVENT_COLUMNS)
  const evLines = [evCols.join(',')]
  for (const e of events) {
    const cfg = e.snap.cfg
    const row: Record<string, string> = {
      schema: SCHEMA_V1,
      session_id: sessionId,
      lap_id: String(e.lapId),
      elapsed_s: f(e.t, 6),
      utc_iso: utc(e.t),
      unity_frame: String(Math.floor(e.t * frameHz)),
      event_type: e.type,
      event_value: e.value,
      details: e.details.replaceAll(',', ';'),
      overlay_enabled: b(e.snap.enabled),
      overlay_gameobject_active: b(e.snap.active),
      overlay_flashing: b(e.snap.flashing),
      overlay_fov: cfg ? String(cfg.fov) : '',
      overlay_aspect: cfg?.aspect ?? '',
      overlay_eye: cfg?.eye ?? '',
      overlay_screen: cfg?.screen ?? 'None',
      overlay_flash_period_s: cfg ? f(cfg.period, 3) : '',
    }
    evLines.push(evCols.map((c) => row[c] ?? '').join(','))
  }

  /* ---------- corners.csv and centerline_colliders.csv (snapshots at lap start) ---------- */
  const cCols = Object.keys(CORNER_COLUMNS)
  const cLines = [cCols.join(',')]
  const kCols = Object.keys(COLLIDER_COLUMNS)
  const kLines = [kCols.join(',')]
  for (const r of runs) {
    const pose = r.plan.track.pose
    const c = corners(r.plan.track)
    c.forEach((local, i) => {
      const row: Record<string, string> = {
        schema: SCHEMA_V1,
        session_id: sessionId,
        lap_id: String(r.plan.lapId),
        elapsed_s: f(r.tStart, 6),
        utc_iso: utc(r.tStart),
        corner_index: String(i),
        corner_name: `Corner${i}`,
        ...v3('corner0_local', local),
        ...v3('world', transformPoint(pose, local)),
        ...v3('corner0_world', pose.position),
        ...q4('corner0_world', pose.rotation),
        corner0_world_scale_x: f(pose.scale[0]),
        corner0_world_scale_y: f(pose.scale[1]),
        corner0_world_scale_z: f(pose.scale[2]),
        ...v3('capsule_start_corner0', [START_OFFSET, CAPSULE_Y, 0]),
      }
      cLines.push(cCols.map((k) => row[k] ?? '').join(','))
    })
    // Walking lane: four boxes centred on the rectangle inset by LANE_INSET, 1.2 m wide.
    const w = r.plan.track.w, d = r.plan.track.d, m = LANE_INSET
    const sides: [Vec3, Vec3, string][] = [
      [[m, 0, m], [w - m, 0, m], 'Lane_South'],
      [[w - m, 0, m], [w - m, 0, d - m], 'Lane_East'],
      [[w - m, 0, d - m], [m, 0, d - m], 'Lane_North'],
      [[m, 0, d - m], [m, 0, m], 'Lane_West'],
    ]
    sides.forEach(([a, bb, name], i) => {
      const len = Math.hypot(bb[0] - a[0], bb[2] - a[2])
      const rot = lookRotation([bb[0] - a[0], 0, bb[2] - a[2]])
      const row: Record<string, string> = {
        schema: SCHEMA_V1,
        session_id: sessionId,
        lap_id: String(r.plan.lapId),
        elapsed_s: f(r.tStart, 6),
        utc_iso: utc(r.tStart),
        segment_index: String(i),
        name,
        collider_type: 'BoxCollider',
        enabled: 'true',
        ...v3('position_corner0', [(a[0] + bb[0]) / 2, 0, (a[2] + bb[2]) / 2]),
        rotation_corner0_qx: f(rot[0], 6),
        rotation_corner0_qy: f(rot[1], 6),
        rotation_corner0_qz: f(rot[2], 6),
        rotation_corner0_qw: f(rot[3], 6),
        ...v3('world_lossy_scale', [1, 1, 1]),
        ...v3('box_center', [0, 1, 0]),
        ...v3('box_size', [1.2, 2, len]),
      }
      kLines.push(kCols.map((k) => row[k] ?? '').join(','))
    })
    // A disabled mesh collider at a corner: listed, never reconstructed.
    const mesh: Record<string, string> = {
      schema: SCHEMA_V1,
      session_id: sessionId,
      lap_id: String(r.plan.lapId),
      elapsed_s: f(r.tStart, 6),
      utc_iso: utc(r.tStart),
      segment_index: '4',
      name: 'CornerArc_NE',
      collider_type: 'MeshCollider',
      enabled: 'false',
      ...v3('position_corner0', [w - m, 0, d - m]),
      rotation_corner0_qx: '0',
      rotation_corner0_qy: '0',
      rotation_corner0_qz: '0',
      rotation_corner0_qw: '1',
      ...v3('world_lossy_scale', [1, 1, 1]),
    }
    kLines.push(kCols.map((k) => mesh[k] ?? '').join(','))
  }

  return {
    sessionId,
    folder: `LabChaseReplay/${sessionId}`,
    samples: lines.join('\n') + '\n',
    events: evLines.join('\n') + '\n',
    corners: cLines.join('\n') + '\n',
    colliders: kLines.join('\n') + '\n',
  }
}

function v3(p: string, v: Vec3): Record<string, string> {
  return { [`${p}_x`]: f(v[0]), [`${p}_y`]: f(v[1]), [`${p}_z`]: f(v[2]) }
}
function q4(p: string, q: Quat): Record<string, string> {
  return { [`${p}_qx`]: f(q[0], 6), [`${p}_qy`]: f(q[1], 6), [`${p}_qz`]: f(q[2], 6), [`${p}_qw`]: f(q[3], 6) }
}
const lerp3 = (a: Vec3, c: Vec3, u: number): Vec3 => [a[0] + (c[0] - a[0]) * u, a[1] + (c[1] - a[1]) * u, a[2] + (c[2] - a[2]) * u]
const norm = (v: Vec3): Vec3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1
  return [v[0] / l, v[1] / l, v[2] / l]
}
