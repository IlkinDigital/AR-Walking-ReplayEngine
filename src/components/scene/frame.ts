import type { LapModel } from '../../state/lapModel'
import { cursorAt, lerpAt, slerp, type SampleCursor } from '../../playback/sampling'
import { nearestOnTrack, type Corners } from '../../geometry/track'
import { toScene, toSceneX, toSceneY, toSceneZ } from '../../geometry/coordinates'
import { stepAt } from '../../data/v1/overlay'
import { nearestOnSegments } from '../../state/lapModelV1'

/** What the deviation indicator measures against. */
export type DeviationTarget = { kind: 'quad'; corners: Corners } | { kind: 'segments'; segs: Float64Array } | null

/**
 * Everything the scene needs for the current instant, computed once per
 * rendered frame by ClockDriver and read by every scene component.
 * Raw recorded values (ux, uy, uz) are kept alongside display and scene values.
 */
export interface FrameState {
  t: number
  cursor: SampleCursor
  /** RAW recorded headset position (Corner0-relative metres), interpolated. */
  ux: number
  uy: number
  uz: number
  /** Displayed horizontal position in the data frame (= raw unless aligned). */
  vx: number
  vz: number
  /** Scene-frame position of what is drawn (via coordinates.ts). */
  sx: number
  sy: number
  sz: number
  /** -1 unknown, 0 off, 1 on at the floor sample. */
  overlay: number
  uncertain: boolean
  /** Index into the session's overlay configs at the floor sample, -1 if none. */
  config: number
  /** Scene position of the in-scene overlay panel this frame, or null when hidden. */
  panel: [number, number, number] | null
  /** Horizontal deviation of the RAW position — the measurement. */
  rawDev: number
  /** Deviation of the displayed position, and its nearest point (data frame). */
  dev: number
  nearX: number
  nearZ: number
  aligned: boolean
  /** Illustrative travel yaw (Unity), may be NaN. */
  travelYaw: number
  /** Recorded quaternion (Unity x,y,z,w) slerped; NaN when unavailable. */
  quat: [number, number, number, number]
  /** Recorded target at this instant, display frame (data units), NaN outside coverage. */
  target: [number, number, number]
  /** Simulated target (data frame), NaN when not computed. */
  sim: [number, number, number]
  /** Hover preview position (scene), or null. */
  hover: [number, number, number] | null
  /* ---- labchase_replay_v1 ---- */
  /** True when the pose is HELD at the previous sample (gap, untracked or missing neighbour). */
  hold: boolean
  /** 0 tracked, 1 not tracked, 2 unknown, at the floor sample. */
  tracking: number
  /** Event-accurate overlay state at this instant: -1 unknown, 0, 1. */
  enabled: number
  active: number
  flashing: number
  /** Index into the v1 session configs, -1 if none. */
  v1Config: number
  /** Recorded capsule rotation (Unity x,y,z,w), slerped; NaN when unavailable. */
  capQuat: [number, number, number, number]
  capsuleHidden: boolean
  /** Recorded capsule waypoint index at the floor sample (NaN unknown, -1 returning). */
  waypoint: number
  /** Recorded target-face point (data frame), NaN when missing. */
  targetFace: [number, number, number]
  /** Session elapsed_s at this instant. */
  sessionT: number
  /** Cumulative horizontal path length, for the illustrative gait phase. */
  pathS: number
  /** Derived horizontal head speed at the floor sample (m/s). */
  speed: number
}

export function createFrameState(): FrameState {
  return {
    t: 0,
    cursor: { i: 0, f: 0 },
    ux: 0, uy: 0, uz: 0,
    vx: 0, vz: 0,
    sx: 0, sy: 0, sz: 0,
    overlay: -1,
    uncertain: false,
    config: -1,
    panel: null,
    rawDev: Number.NaN,
    dev: Number.NaN,
    nearX: Number.NaN,
    nearZ: Number.NaN,
    aligned: false,
    travelYaw: Number.NaN,
    quat: [Number.NaN, Number.NaN, Number.NaN, Number.NaN],
    target: [Number.NaN, Number.NaN, Number.NaN],
    sim: [Number.NaN, Number.NaN, Number.NaN],
    hover: null,
    hold: false,
    tracking: 2,
    enabled: -1,
    active: -1,
    flashing: -1,
    v1Config: -1,
    capQuat: [Number.NaN, Number.NaN, Number.NaN, Number.NaN],
    capsuleHidden: false,
    waypoint: Number.NaN,
    targetFace: [Number.NaN, Number.NaN, Number.NaN],
    sessionT: Number.NaN,
    pathS: 0,
    speed: Number.NaN,
  }
}

const near = { x: 0, z: 0, d: 0 }
const hoverCursor: SampleCursor = { i: 0, f: 0 }

const nearSeg = { x: 0, z: 0 }

/** `ref` may be a bare corner list (legacy call sites) or an explicit deviation target. */
export function computeFrame(m: LapModel, refIn: Corners | DeviationTarget, t: number, hoverT: number | null, out: FrameState) {
  const ref: DeviationTarget = Array.isArray(refIn) ? { kind: 'quad', corners: refIn } : refIn
  if (m.v1) return computeFrameV1(m, ref, t, hoverT, out)
  const corners = ref?.kind === 'quad' ? ref.corners : null
  out.t = t
  const c = cursorAt(m.t, t, out.cursor)
  out.ux = lerpAt(m.x, c)
  out.uy = lerpAt(m.y, c)
  out.uz = lerpAt(m.z, c)
  out.aligned = m.view.aligned
  out.vx = m.view.aligned ? lerpAt(m.view.x, c) : out.ux
  out.vz = m.view.aligned ? lerpAt(m.view.z, c) : out.uz
  out.sx = toSceneX(out.vx)
  out.sy = toSceneY(out.uy)
  out.sz = toSceneZ(out.vz)
  out.overlay = m.state[c.i] ?? -1
  out.uncertain = m.uncertain[c.i] === 1
  out.config = m.configIndex[c.i] ?? -1
  if (corners) {
    out.rawDev = nearestOnTrack(corners, out.ux, out.uz, near).d
    nearestOnTrack(corners, out.vx, out.vz, near)
    out.dev = near.d
    out.nearX = near.x
    out.nearZ = near.z
  } else {
    out.rawDev = out.dev = out.nearX = out.nearZ = Number.NaN
  }
  out.travelYaw = m.travelYaw[c.i] ?? Number.NaN
  if (m.quaternion && c.i + 1 < m.n) slerp(m.quaternion, c.i * 4, m.quaternion, (c.i + 1) * 4, c.f, out.quat)
  else if (m.quaternion) for (let k = 0; k < 4; k++) out.quat[k] = m.quaternion[c.i * 4 + k]!
  if (m.target) {
    out.target[0] = lerpAt(m.target.vx, c)
    out.target[1] = lerpAt(m.target.y, c)
    out.target[2] = lerpAt(m.target.vz, c)
  }
  if (m.simulated) {
    const i = c.i * 3
    const j = Math.min(m.n - 1, c.i + 1) * 3
    for (let k = 0; k < 3; k++) out.sim[k] = m.simulated[i + k]! + (m.simulated[j + k]! - m.simulated[i + k]!) * c.f
  }
  if (hoverT === null) out.hover = null
  else {
    const h = cursorAt(m.t, hoverT, hoverCursor)
    out.hover = toScene(lerpAt(m.view.x, h), lerpAt(m.y, h), lerpAt(m.view.z, h))
  }
  return out
}

/**
 * v1: same instant, but the pose is held (not interpolated) whenever the
 * bracketing samples are separated by a gap, either is untracked, or either
 * is missing. Overlay state comes from the event timeline at the exact time.
 */
function computeFrameV1(m: LapModel, ref: DeviationTarget, t: number, hoverT: number | null, out: FrameState) {
  const v = m.v1!
  out.t = t
  const c = cursorAt(m.t, t, out.cursor)
  const canLerp = c.i + 1 < m.n && v.interpOk[c.i] === 1
  out.hold = c.f > 0 && !canLerp
  if (!canLerp) c.f = 0
  out.ux = out.vx = lerpAt(m.x, c)
  out.uy = lerpAt(m.y, c)
  out.uz = out.vz = lerpAt(m.z, c)
  out.aligned = false
  out.sx = toSceneX(out.vx)
  out.sy = toSceneY(out.uy)
  out.sz = toSceneZ(out.vz)
  out.tracking = v.tracking[c.i] ?? 2
  out.sessionT = v.t0 + t
  out.pathS = lerpAt(v.pathLength, c)
  out.speed = m.kinematics.speed[c.i] ?? Number.NaN

  const st = v.t0 + t
  out.enabled = stepAt(v.overlay.enabled, st)
  out.active = stepAt(v.overlay.active, st)
  out.flashing = stepAt(v.overlay.flashing, st)
  out.v1Config = out.enabled === 1 ? stepAt(v.overlay.config, st) : -1
  // Shared fields used by the overlay panel and path underlay.
  out.overlay = out.enabled
  out.config = out.v1Config
  out.uncertain = false

  if (ref?.kind === 'quad') {
    nearestOnTrack(ref.corners, out.ux, out.uz, near)
    out.rawDev = out.dev = near.d
    out.nearX = near.x
    out.nearZ = near.z
  } else if (ref?.kind === 'segments') {
    out.rawDev = out.dev = nearestOnSegments(ref.segs, out.ux, out.uz, nearSeg)
    out.nearX = nearSeg.x
    out.nearZ = nearSeg.z
  } else out.rawDev = out.dev = out.nearX = out.nearZ = Number.NaN
  if (!Number.isFinite(out.ux)) out.rawDev = out.dev = Number.NaN

  out.travelYaw = m.travelYaw[c.i] ?? Number.NaN
  if (m.quaternion && canLerp) slerp(m.quaternion, c.i * 4, m.quaternion, (c.i + 1) * 4, c.f, out.quat)
  else if (m.quaternion) for (let k = 0; k < 4; k++) out.quat[k] = m.quaternion[c.i * 4 + k]!

  const cap = v.capsule
  if (cap) {
    const capLerp = canLerp && Number.isFinite(cap.x[c.i + 1]!)
    const cc = capLerp ? c : { i: c.i, f: 0 }
    out.target[0] = lerpAt(cap.x, cc)
    out.target[1] = lerpAt(cap.y, cc)
    out.target[2] = lerpAt(cap.z, cc)
    if (capLerp) slerp(cap.q, c.i * 4, cap.q, (c.i + 1) * 4, c.f, out.capQuat)
    else for (let k = 0; k < 4; k++) out.capQuat[k] = cap.q[c.i * 4 + k]!
  } else {
    out.target[0] = out.target[1] = out.target[2] = Number.NaN
    out.capQuat[0] = out.capQuat[1] = out.capQuat[2] = out.capQuat[3] = Number.NaN
  }
  out.capsuleHidden = v.capsuleHidden.some(([a, b]) => t >= a && t < b)
  out.waypoint = v.waypoint[c.i] ?? Number.NaN
  out.targetFace[0] = v.targetFace.x[c.i]!
  out.targetFace[1] = v.targetFace.y[c.i]!
  out.targetFace[2] = v.targetFace.z[c.i]!
  out.sim[0] = out.sim[1] = out.sim[2] = Number.NaN

  if (hoverT === null) out.hover = null
  else {
    const h = cursorAt(m.t, hoverT, hoverCursor)
    if (!(h.i + 1 < m.n && v.interpOk[h.i] === 1)) h.f = 0
    out.hover = toScene(lerpAt(m.x, h), lerpAt(m.y, h), lerpAt(m.z, h))
  }
  return out
}
