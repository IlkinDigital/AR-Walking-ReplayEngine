/**
 * Lap model for labchase_replay_v1 sessions.
 *
 * It fills the format-independent LapModel fields (so playback, the scene,
 * the charts and the transport work unchanged) and adds `v1` with everything
 * the new format records: head and capsule poses, runtime geometry, centerline
 * colliders, and the event-accurate overlay timeline.
 *
 * Time: model.t is lap time = elapsed_s − lap.t0, where lap.t0 is the earlier
 * of the lap's first sample and its LAP_STARTED event. Events keep their own
 * timestamps; they are never snapped to samples.
 */
import { finiteStats, median } from '../data/numeric'
import type { Interval, OverlaySummary } from '../data/overlays'
import type { Lap, OverlayConfig, QcMessage, TrackConfig } from '../data/types'
import { computeKinematics } from '../data/kinematics'
import type { ColliderSet, LapGeometry, ReconstructedBox } from '../data/v1/geometry'
import { stepAt, stepChanges, stepIntervals, type StepSeries, type V1OverlayConfig } from '../data/v1/overlay'
import type { TrackMove, V1Event, V1Lap, V1Session } from '../data/v1/session'
import { CANONICAL_TRACK, closestReference } from '../geometry/track'
import { angleBetweenDeg, toEulerDeg } from '../geometry/quat'
import { extentOf, NO_ALIGNMENT } from '../geometry/coordinates'
import { displayFloorY, travelHeading, type Bounds, type LapModel } from './lapModel'

export interface LapEventV1 {
  e: V1Event
  /** Lap time of the event (its own elapsed_s − lap.t0). */
  lapT: number
}

export interface ConfigSegment {
  a: number
  b: number
  config: number
}

export interface V1LapData {
  session: V1Session
  lap: V1Lap
  /** Session elapsed_s at lap time 0. */
  t0: number
  /** Original elapsed_s of each sample (unchanged). */
  sessionT: Float64Array
  /** 0 tracked, 1 not tracked, 2 unknown. */
  tracking: Uint8Array
  /** 1 when interpolating from sample i to i+1 is allowed (no gap, both tracked, both finite). */
  interpOk: Uint8Array
  capsule: { x: Float64Array; y: Float64Array; z: Float64Array; q: Float64Array; covered: number } | null
  capsuleSpeed: Float64Array
  capsuleCommanded: Float64Array
  waypoint: Float64Array
  returning: Int8Array
  lapRunning: Int8Array
  targetFace: { x: Float64Array; y: Float64Array; z: Float64Array }
  targetYaw: Float64Array
  targetPitch: Float64Array
  /** DERIVED from the recorded head quaternion (Unity Euler, degrees); NaN while untracked. */
  headEuler: { yaw: Float64Array; pitch: Float64Array; roll: Float64Array }
  /** DERIVED head angular speed, deg/s. */
  angularSpeed: Float64Array
  /** Cumulative horizontal head path length (m), for the illustrative gait phase. */
  pathLength: Float64Array
  overlay: {
    source: V1Session['overlay']['source']
    enabled: StepSeries
    active: StepSeries
    flashing: StepSeries
    config: StepSeries
    /** Lap-time intervals. */
    enabledIntervals: Interval[]
    activePulses: Interval[]
    flashingIntervals: Interval[]
    unknownIntervals: Interval[]
    configSegments: ConfigSegment[]
    configsInLap: number[]
    /** Lap-time transition counts. */
    toggles: number
  }
  configs: V1OverlayConfig[]
  events: LapEventV1[]
  geometry: LapGeometry | null
  geometryFrom: 'own' | 'borrowed' | 'nominal' | 'none'
  colliders: ColliderSet | null
  collidersFrom: 'own' | 'borrowed' | 'none'
  /** Enabled reconstructed centerline segments, interleaved ax, az, bx, bz. */
  centerline: { segs: Float64Array; boxes: ReconstructedBox[] } | null
  /** DERIVED horizontal distance from the head to the reconstructed centerline. */
  centerlineDev: Float64Array | null
  /** DERIVED: 1 when the head is inside an enabled collider footprint. */
  insideLane: Int8Array | null
  trackMove: TrackMove | null
  trackingLoss: Interval[]
  runningIntervals: Interval[]
  returningIntervals: Interval[]
  pausedIntervals: Interval[]
  capsuleHidden: Interval[]
  /** Route direction inferred from the recorded capsule path. */
  direction: 'clockwise' | 'counter-clockwise' | null
  /** Active part of the lap: LAP_STARTED → LAP_ENDED, lap time. */
  activeSpan: Interval | null
  warnings: QcMessage[]
}

export interface V1ModelOptions {
  /** Draw the nominal LabChase track when no corners were recorded (labelled configured). */
  nominalTrackFallback: boolean
}

const intervalsOf = (t: ArrayLike<number>, pred: (i: number) => boolean, end: number): Interval[] => {
  const out: Interval[] = []
  let start: number | null = null
  for (let i = 0; i < t.length; i++) {
    const on = pred(i)
    if (on && start === null) start = t[i]!
    if (!on && start !== null) {
      if (t[i]! > start) out.push([start, t[i]!])
      start = null
    }
  }
  if (start !== null && end > start) out.push([start, end])
  return out
}

/** Nearest lap with a complete snapshot, preferring later laps (lap 0 borrows lap 1). */
function pick<T>(lap: V1Lap, laps: V1Lap[], map: Map<number, T>, ok: (v: T) => boolean): { v: T; from: number } | null {
  const own = map.get(lap.lapId)
  if (own && ok(own)) return { v: own, from: lap.lapId }
  const others = laps
    .filter((l) => l.lapId !== lap.lapId && map.has(l.lapId) && ok(map.get(l.lapId)!))
    .sort((a, b) => Math.abs(a.index - lap.index) - Math.abs(b.index - lap.index) || b.index - a.index)
  return others[0] ? { v: map.get(others[0].lapId)!, from: others[0].lapId } : null
}

/** Shoelace sign of the recorded capsule path: + counter-clockwise from above (+X right, +Z up). */
export function inferDirection(x: ArrayLike<number>, z: ArrayLike<number>): 'clockwise' | 'counter-clockwise' | null {
  let area = 0
  let px = Number.NaN, pz = Number.NaN, n = 0
  for (let i = 0; i < x.length; i++) {
    const cx = x[i]!, cz = z[i]!
    if (!Number.isFinite(cx) || !Number.isFinite(cz)) continue
    if (Number.isFinite(px)) area += px * cz - cx * pz
    px = cx
    pz = cz
    n++
  }
  if (n < 10 || Math.abs(area / 2) < 1) return null
  return area > 0 ? 'counter-clockwise' : 'clockwise'
}

function segDistance(segs: Float64Array, px: number, pz: number, out?: { x: number; z: number }): number {
  let best = Infinity
  for (let k = 0; k < segs.length; k += 4) {
    const ax = segs[k]!, az = segs[k + 1]!, bx = segs[k + 2]!, bz = segs[k + 3]!
    const vx = bx - ax, vz = bz - az
    const l2 = vx * vx + vz * vz
    let u = l2 > 0 ? ((px - ax) * vx + (pz - az) * vz) / l2 : 0
    u = u < 0 ? 0 : u > 1 ? 1 : u
    const qx = ax + u * vx, qz = az + u * vz
    const d = (px - qx) ** 2 + (pz - qz) ** 2
    if (d < best) {
      best = d
      if (out) {
        out.x = qx
        out.z = qz
      }
    }
  }
  return Math.sqrt(best)
}
export { segDistance as nearestOnSegments }

function insideQuad(q: [number, number][], x: number, z: number): boolean {
  let pos = false, neg = false
  for (let i = 0; i < 4; i++) {
    const a = q[i]!, b = q[(i + 1) % 4]!
    const s = (b[0] - a[0]) * (z - a[1]) - (b[1] - a[1]) * (x - a[0])
    if (s > 0) pos = true
    if (s < 0) neg = true
  }
  return !(pos && neg)
}

/** v1 configuration as the shared OverlayConfig the scene panel understands. */
export function toDisplayConfig(c: V1OverlayConfig): OverlayConfig {
  const s = c.screen.trim().toLowerCase()
  return {
    fov: c.fov ?? Number.NaN,
    orientation: c.orientation ?? 'Square',
    eyes: c.eye.toLowerCase() === 'monocular' ? 'Monocular' : 'Binocular',
    screen: s === 'bsod' ? 'BSOD' : s === 'white' ? 'WHITE' : s === 'none' ? 'NONE' : 'UNSPECIFIED',
    label: c.label,
  }
}

export function v1LapToLap(l: V1Lap): Lap {
  return { index: l.index, label: l.label, startIdx: l.startIdx, stopIdx: l.stopIdx, complete: l.status === 'completed', endReason: 'v1' }
}

/** Seconds of recording shown after a lap's LAP_ENDED event. */
export const LAP_TAIL_S = 1

export function buildV1LapModel(session: V1Session, lap: V1Lap, opts: V1ModelOptions = { nominalTrackFallback: false }): LapModel {
  const s = session.samples
  const a = lap.startIdx
  // The view ends LAP_TAIL_S after LAP_ENDED. The segment itself (lap.t1) runs on
  // to the next lap or the session end; those idle samples stay in the session
  // but are not part of the lap's playback, timeline or charts.
  const viewEnd = lap.endedS !== null ? Math.min(lap.t1, lap.endedS + LAP_TAIL_S) : lap.t1
  let b = lap.stopIdx + 1
  while (b > a + 1 && s.t[b - 1]! > viewEnd + 1e-9) b--
  const n = b - a
  const t0 = lap.t0
  const sessionT = s.t.subarray(a, b)
  const t = new Float64Array(n)
  for (let i = 0; i < n; i++) t[i] = i ? Math.max(t[i - 1]!, sessionT[i]! - t0) : Math.max(0, sessionT[i]! - t0)
  const duration = Math.max(viewEnd - t0, n ? t[n - 1]! : 0)
  const x = s.head.x.subarray(a, b), y = s.head.y.subarray(a, b), z = s.head.z.subarray(a, b)
  const tracking = s.tracking.subarray(a, b)
  const gapS = s.stats.gapThresholdS
  const warnings: QcMessage[] = []

  // Interpolation is allowed only between two tracked, finite, closely spaced samples.
  const finiteHead = (i: number) => Number.isFinite(x[i]!) && Number.isFinite(y[i]!) && Number.isFinite(z[i]!)
  const interpOk = new Uint8Array(n)
  for (let i = 0; i + 1 < n; i++) interpOk[i] = t[i + 1]! - t[i]! <= gapS && tracking[i] !== 1 && tracking[i + 1] !== 1 && finiteHead(i) && finiteHead(i + 1) ? 1 : 0
  const gaps: Interval[] = []
  if (n && t[0]! > gapS) gaps.push([0, t[0]!])
  for (let i = 1; i < n; i++) if (t[i]! - t[i - 1]! > gapS) gaps.push([t[i - 1]!, t[i]!])
  if (n && duration - t[n - 1]! > gapS) gaps.push([t[n - 1]!, duration])
  const trackingLoss = intervalsOf(t, (i) => tracking[i] === 1, duration)

  // Derived metrics exclude untracked samples.
  const mx = new Float64Array(n), mz = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const ok = tracking[i] !== 1
    mx[i] = ok ? x[i]! : Number.NaN
    mz[i] = ok ? z[i]! : Number.NaN
  }
  const kinematics = computeKinematics(t, mx, mz, { gapThresholdS: gapS })
  // The local fit can reach across an untracked sample; never report a value AT one.
  for (let i = 0; i < n; i++) if (tracking[i] === 1) kinematics.speed[i] = kinematics.accel[i] = Number.NaN

  const q = s.head.q.subarray(a * 4, b * 4)
  const yaw = new Float64Array(n), pitch = new Float64Array(n), roll = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    if (tracking[i] === 1 || !Number.isFinite(q[i * 4]!)) {
      yaw[i] = pitch[i] = roll[i] = Number.NaN
      continue
    }
    const e = toEulerDeg(q, i * 4)
    yaw[i] = e.yaw
    pitch[i] = e.pitch
    roll[i] = e.roll
  }
  const angularSpeed = new Float64Array(n).fill(Number.NaN)
  for (let i = 1; i + 1 < n; i++) {
    if (!interpOk[i - 1] || !interpOk[i]) continue
    const dt = t[i + 1]! - t[i - 1]!
    if (dt > 0) angularSpeed[i] = angleBetweenDeg(q, (i - 1) * 4, q, (i + 1) * 4) / dt
  }
  const pathLength = new Float64Array(n)
  for (let i = 1; i < n; i++) {
    const d = interpOk[i - 1] ? Math.hypot(x[i]! - x[i - 1]!, z[i]! - z[i - 1]!) : 0
    pathLength[i] = pathLength[i - 1]! + (Number.isFinite(d) ? d : 0)
  }

  // Capsule: recorded pose, used directly.
  const cx = s.capsule.x.subarray(a, b), cy = s.capsule.y.subarray(a, b), cz = s.capsule.z.subarray(a, b)
  let covered = 0
  for (let i = 0; i < n; i++) if (Number.isFinite(cx[i]!) && Number.isFinite(cy[i]!) && Number.isFinite(cz[i]!)) covered++
  const capsule = covered ? { x: cx, y: cy, z: cz, q: s.capsule.q.subarray(a * 4, b * 4), covered } : null
  if (!capsule) warnings.push({ level: 'warn', code: 'capsule.none', text: 'No recorded capsule position in this lap. The capsule is not drawn (nothing is simulated).' })

  // Runtime geometry, never hard-coded unless the user opts in to the nominal layout.
  const g = pick(lap, session.laps, session.geometry, (v) => v.complete)
  const geometry = g?.v ?? null
  const geometryFrom: V1LapData['geometryFrom'] = g ? (g.from === lap.lapId ? 'own' : 'borrowed') : opts.nominalTrackFallback ? 'nominal' : 'none'
  const runningIdx: number[] = []
  const lapRunning = s.lapRunning.subarray(a, b)
  for (let i = 0; i < n; i++) if (lapRunning[i] === 1) runningIdx.push(i)
  const dirX = runningIdx.length > 20 ? runningIdx.map((i) => cx[i]!) : Array.from(cx)
  const dirZ = runningIdx.length > 20 ? runningIdx.map((i) => cz[i]!) : Array.from(cz)
  const direction = inferDirection(dirX, dirZ)
  let track: TrackConfig | null = null
  if (geometry) {
    track = {
      corners: geometry.corners.map((c) => [c.local[0], c.local[2]] as [number, number]),
      source: 'recorded',
      cornerY: geometry.corners.map((c) => c.local[1]),
      cornerNames: geometry.corners.map((c) => c.name),
      capsuleStart: geometry.capsuleStart,
      direction,
      directionFrom: 'recorded-capsule-path',
      lapId: g!.from,
      borrowedFromLap: g!.from === lap.lapId ? null : g!.from,
      note: g!.from === lap.lapId ? `Recorded at the start of lap ${lap.lapId}` : `Borrowed from lap ${g!.from}: no snapshot for this lap`,
    }
    if (g!.from !== lap.lapId) warnings.push({ level: 'warn', code: 'geometry.borrowed', text: `No corner snapshot for ${lap.label}; the track shown is lap ${g!.from}'s snapshot and may not match this lap.` })
  } else if (opts.nominalTrackFallback) {
    track = { ...CANONICAL_TRACK, direction: 'counter-clockwise', directionFrom: 'configured', note: 'Nominal LabChase layout (configured, NOT recorded)' }
  }
  const reference = track ? closestReference(x, z, track.corners) : null
  if (reference) for (let i = 0; i < n; i++) if (tracking[i] === 1) reference.dist[i] = reference.signed[i] = Number.NaN

  const k = pick(lap, session.laps, session.colliders, (v) => v.boxes.length > 0)
  const colliders = k?.v ?? null
  let centerline: V1LapData['centerline'] = null
  let centerlineDev: Float64Array | null = null
  let insideLane: Int8Array | null = null
  if (colliders) {
    const boxes = colliders.boxes.filter((bx) => bx.enabled !== 0)
    if (boxes.length) {
      const segs = new Float64Array(boxes.length * 4)
      boxes.forEach((bx, j) => segs.set([bx.a[0], bx.a[2], bx.b[0], bx.b[2]], j * 4))
      centerline = { segs, boxes }
      centerlineDev = new Float64Array(n)
      insideLane = new Int8Array(n)
      for (let i = 0; i < n; i++) {
        if (tracking[i] === 1 || !finiteHead(i)) {
          centerlineDev[i] = Number.NaN
          insideLane[i] = -1
          continue
        }
        centerlineDev[i] = segDistance(segs, x[i]!, z[i]!)
        insideLane[i] = boxes.some((bx) => insideQuad(bx.footprint, x[i]!, z[i]!)) ? 1 : 0
      }
    }
    if (k!.from !== lap.lapId) warnings.push({ level: 'warn', code: 'colliders.borrowed', text: `No collider snapshot for ${lap.label}; the centerline shown is lap ${k!.from}'s.` })
    if (!colliders.reconstructable) warnings.push({ level: 'warn', code: 'colliders.partial', text: 'Some enabled centerline colliders could not be reconstructed, so the centerline is incomplete.' })
  }

  // Overlay, in lap time.
  const ov = session.overlay
  const end = t0 + duration
  const shift = (iv: Interval[]) => iv.map(([p, r]) => [p - t0, r - t0] as Interval)
  const enabledIntervals = shift(stepIntervals(ov.enabled, t0, end, (v) => v === 1))
  const activePulses = shift(stepIntervals(ov.active, t0, end, (v) => v === 1))
  const flashingIntervals = shift(stepIntervals(ov.flashing, t0, end, (v) => v === 1))
  const unknownIntervals = shift(stepIntervals(ov.enabled, t0, end, (v) => v === -1))
  const cuts = new Set<number>([t0])
  for (const c of [...stepChanges(ov.enabled, t0, end), ...stepChanges(ov.config, t0, end)]) cuts.add(c.t)
  const times = [...cuts].sort((p, r) => p - r)
  const configSegments: ConfigSegment[] = []
  times.forEach((ta, j) => {
    const tb = times[j + 1] ?? end
    if (tb <= ta || stepAt(ov.enabled, ta) !== 1) return
    const c = stepAt(ov.config, ta)
    const last = configSegments[configSegments.length - 1]
    if (last && last.config === c && Math.abs(last.b - (ta - t0)) < 1e-9) last.b = tb - t0
    else configSegments.push({ a: ta - t0, b: tb - t0, config: c })
  })
  const configsInLap = [...new Set(configSegments.map((c) => c.config))]
  const toggles = stepChanges(ov.active, t0, end).length

  // Per-sample overlay state for the shared views (path underlay, tooltips).
  const state = new Int8Array(n)
  const configIndex = new Int16Array(n)
  for (let i = 0; i < n; i++) {
    state[i] = stepAt(ov.enabled, sessionT[i]!)
    configIndex[i] = state[i] === 1 ? stepAt(ov.config, sessionT[i]!) : -1
  }

  // Events with their own timestamps.
  const events: LapEventV1[] = session.events.filter((e) => e.t >= t0 - 1e-9 && e.t <= end + 1e-9).map((e) => ({ e, lapT: e.t - t0 }))
  const pausedIntervals: Interval[] = []
  let pauseStart: number | null = null
  for (const { e, lapT } of events) {
    if (e.type === 'APPLICATION_PAUSED') pauseStart = lapT
    if (e.type === 'APPLICATION_RESUMED' && pauseStart !== null) {
      pausedIntervals.push([pauseStart, lapT])
      pauseStart = null
    }
  }
  if (pauseStart !== null) pausedIntervals.push([pauseStart, duration])
  const capsuleHidden: Interval[] = []
  {
    let hiddenFrom: number | null = null
    for (const ev of session.events) {
      if (ev.type !== 'CAPSULE_MATERIAL_VISIBILITY') continue
      const v = ev.value.trim().toLowerCase()
      const hidden = /^(false|hidden|invisible|off|0|disabled)$/.test(v)
      const visible = /^(true|visible|shown|on|1|enabled)$/.test(v)
      if (hidden && hiddenFrom === null) hiddenFrom = ev.t
      if (visible && hiddenFrom !== null) {
        if (ev.t > t0 && hiddenFrom < end) capsuleHidden.push([Math.max(0, hiddenFrom - t0), Math.min(duration, ev.t - t0)])
        hiddenFrom = null
      }
    }
    if (hiddenFrom !== null && hiddenFrom < end) capsuleHidden.push([Math.max(0, hiddenFrom - t0), duration])
  }

  const returning = s.returning.subarray(a, b)
  const runningIntervals = intervalsOf(t, (i) => lapRunning[i] === 1, duration)
  const returningIntervals = intervalsOf(t, (i) => returning[i] === 1, duration)
  const activeSpan: Interval | null = lap.startedS !== null ? [lap.startedS - t0, (lap.endedS ?? end) - t0] : null

  const trackMove = session.trackMoves.get(lap.index) ?? null
  if (trackMove) warnings.push({ level: 'warn', code: 'track.moved', text: `The virtual track moved during this lap from ${(trackMove.t - t0).toFixed(2)} s (up to ${trackMove.maxShiftM.toFixed(3)} m, ${trackMove.maxTurnDeg.toFixed(1)}°). The lap-start geometry may not apply after that.` })

  // Bounds: everything that is drawn.
  const bounds: Bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity }
  const grow = (px: number, py: number, pz: number) => {
    if (Number.isFinite(px)) { bounds.minX = Math.min(bounds.minX, px); bounds.maxX = Math.max(bounds.maxX, px) }
    if (Number.isFinite(py)) { bounds.minY = Math.min(bounds.minY, py); bounds.maxY = Math.max(bounds.maxY, py) }
    if (Number.isFinite(pz)) { bounds.minZ = Math.min(bounds.minZ, pz); bounds.maxZ = Math.max(bounds.maxZ, pz) }
  }
  for (let i = 0; i < n; i++) {
    grow(x[i]!, y[i]!, z[i]!)
    if (capsule) grow(cx[i]!, cy[i]!, cz[i]!)
  }
  if (track) for (const [px, pz] of track.corners) grow(px, 0, pz)
  if (centerline) for (const bx of centerline.boxes) for (const [px, pz] of bx.footprint) grow(px, 0, pz)
  if (!Number.isFinite(bounds.minX)) Object.assign(bounds, { minX: -1, maxX: 1, minY: 0, maxY: 2, minZ: -1, maxZ: 1 })
  bounds.minY = Math.min(bounds.minY, 0)

  const dts: number[] = []
  for (let i = 1; i < n; i++) dts.push(t[i]! - t[i - 1]!)
  const medDt = median(dts)
  const medY = median(y)
  const bodyFromData = Number.isFinite(medY) && medY >= 1.1 && medY <= 2.1
  const configLabel = (c: number) => (c >= 0 ? session.configs[c]!.label : 'configuration not recorded')
  const activeS = enabledIntervals.reduce((acc, [p, r]) => acc + (r - p), 0)
  const longest = new Map<number, number>()
  for (const c of configSegments) longest.set(c.config, (longest.get(c.config) ?? 0) + (c.b - c.a))
  const main = [...longest].sort((p, r) => r[1] - p[1])[0]
  const overlay: OverlaySummary = {
    configuration: main ? configLabel(main[0]) : enabledIntervals.length ? 'configuration not recorded' : 'Overlay not enabled in this lap',
    config: main && main[0] >= 0 ? toDisplayConfig(session.configs[main[0]]!) : null,
    known: Boolean(main && main[0] >= 0),
    multiple: configsInLap.length > 1,
    configHistory: configsInLap.map(configLabel),
    activeS,
    intervals: enabledIntervals,
    unknownIntervals,
    uncertainIntervals: [],
    events: events.filter((e) => e.e.type === 'OVERLAY_SHOW' || e.e.type === 'OVERLAY_HIDE').length,
    undecodedEvents: 0,
    carriedIn: null,
  }

  const v1: V1LapData = {
    session,
    lap,
    t0,
    sessionT,
    tracking,
    interpOk,
    capsule,
    capsuleSpeed: s.capsuleSpeed.subarray(a, b),
    capsuleCommanded: s.capsuleCommanded.subarray(a, b),
    waypoint: s.waypoint.subarray(a, b),
    returning,
    lapRunning,
    targetFace: { x: s.targetFace.x.subarray(a, b), y: s.targetFace.y.subarray(a, b), z: s.targetFace.z.subarray(a, b) },
    targetYaw: s.targetYaw.subarray(a, b),
    targetPitch: s.targetPitch.subarray(a, b),
    headEuler: { yaw, pitch, roll },
    angularSpeed,
    pathLength,
    overlay: { source: ov.source, enabled: ov.enabled, active: ov.active, flashing: ov.flashing, config: ov.config, enabledIntervals, activePulses, flashingIntervals, unknownIntervals, configSegments, configsInLap, toggles },
    configs: session.configs,
    events,
    geometry,
    geometryFrom,
    colliders,
    collidersFrom: k ? (k.from === lap.lapId ? 'own' : 'borrowed') : 'none',
    centerline,
    centerlineDev,
    insideLane,
    trackMove,
    trackingLoss,
    runningIntervals,
    returningIntervals,
    pausedIntervals,
    capsuleHidden,
    direction,
    activeSpan,
    warnings,
  }

  return {
    format: 'v1',
    track,
    sessionT0: t0 - session.t0,
    lap: v1LapToLap(lap),
    i0: a,
    n,
    t,
    duration,
    clockS: sessionT,
    line: s.line.subarray(a, b),
    x,
    y,
    z,
    view: { x, z, aligned: false, alignment: NO_ALIGNMENT },
    rawExtent: extentOf(x, y, z),
    state,
    configIndex,
    uncertain: new Uint8Array(n),
    overlay,
    events: [],
    reference,
    refStats: reference ? finiteStats(reference.dist) : null,
    alignedReference: null,
    alignedStats: null,
    distance: s.distance.subarray(a, b),
    legacyDeviation: null,
    legacyMasked: 0,
    pitch: null,
    yaw: null,
    roll: null,
    target: capsule ? { x: cx, y: cy, z: cz, vx: cx, vz: cz, covered, label: 'Recorded capsule (capsule_corner0_*)', origin: 'recorded-v1' } : null,
    simulated: null,
    simulatedError: 'Not used: this recording contains the capsule pose.',
    quaternion: q,
    gaps,
    kinematics,
    speedStats: finiteStats(kinematics.speed),
    bounds,
    bodyEyeHeight: bodyFromData ? medY : 1.6,
    bodyHeightFrom: bodyFromData ? 'median-head-height' : 'nominal',
    floorY: displayFloorY(medY, bodyFromData),
    travelYaw: travelHeading(t, mx, mz),
    sampleRateHz: Number.isFinite(medDt) && medDt > 0 ? 1 / medDt : Number.NaN,
    v1,
  }
}
