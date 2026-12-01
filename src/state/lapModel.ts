import { lapTime } from '../data/laps'
import { finiteStats, median } from '../data/numeric'
import { stateIntervals, summarizeLapOverlay, type Interval, type OverlaySummary } from '../data/overlays'
import type { AlignedTarget, Lap, OverlayEvent, Session, TrackConfig } from '../data/types'
import { constantSpeedCapsule } from '../geometry/simulatedCapsule'
import { closestReference, type ReferenceResult } from '../geometry/track'
import { computeKinematics, type Kinematics } from '../data/kinematics'
import { alignSeries, extentOf, NO_ALIGNMENT, type Alignment, type Extent } from '../geometry/coordinates'
import type { V1LapData } from './lapModelV1'
import type { V1Session } from '../data/v1/session'
import { stepIntervals } from '../data/v1/overlay'
import { v1LapToLap } from './lapModelV1'

export interface LapEvent extends OverlayEvent {
  /** Lap-relative seconds (time of the sample the event applies from). */
  lapT: number
}

export interface Bounds {
  minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number
}

export interface LapModel {
  /** Which recording format this lap came from. */
  format: 'legacy' | 'v1'
  /** Reference track actually used for this lap (runtime corners for v1), or null. */
  track: TrackConfig | null
  /** Session-overview seconds at lap time 0 (for the whole-recording strip). */
  sessionT0: number
  /** labchase_replay_v1 additions; null for legacy recordings. */
  v1: V1LapData | null
  lap: Lap
  i0: number
  n: number
  /** Lap-relative playback time, forced non-decreasing. */
  t: Float64Array
  duration: number
  clockS: Float64Array
  line: Int32Array
  /** RAW recorded headset position, Corner0-relative metres. Never modified. */
  x: Float64Array
  y: Float64Array
  z: Float64Array
  /**
   * Horizontal position used for DISPLAY. Identical arrays to x/z unless a
   * diagnostic alignment is enabled, in which case these are aligned copies.
   */
  view: { x: Float64Array; z: Float64Array; aligned: boolean; alignment: Alignment }
  /** Extent of the raw recorded positions in this lap. */
  rawExtent: Extent
  state: Int8Array
  configIndex: Int16Array
  uncertain: Uint8Array
  overlay: OverlaySummary
  events: LapEvent[]
  /** Deviation of the RAW recorded positions. The only deviation reported as a measurement. */
  reference: ReferenceResult | null
  refStats: ReturnType<typeof finiteStats> | null
  /** Deviation after the diagnostic alignment; null unless the alignment is enabled. */
  alignedReference: ReferenceResult | null
  alignedStats: ReturnType<typeof finiteStats> | null
  distance: Float64Array | null
  /** Legacy Deviation with negative sentinels masked to NaN (as legacy did). */
  legacyDeviation: Float64Array | null
  legacyMasked: number
  pitch: Float64Array | null
  yaw: Float64Array | null
  roll: Float64Array | null
  /** Recorded capsule: raw x/z plus display (vx/vz, aligned like the headset). */
  target: { x: Float64Array; y: Float64Array; z: Float64Array; vx: Float64Array; vz: Float64Array; covered: number; label: string; origin: AlignedTarget['origin'] } | null
  /** Interleaved x,y,z; ILLUSTRATIVE only. */
  simulated: Float64Array | null
  simulatedError: string | null
  quaternion: Float64Array | null
  gaps: Interval[]
  /** Horizontal headset speed and tangential acceleration, derived from RAW positions. */
  kinematics: Kinematics
  speedStats: ReturnType<typeof finiteStats>
  bounds: Bounds
  /** Head height used to size the illustrative body, and where it came from. */
  bodyEyeHeight: number
  bodyHeightFrom: 'median-head-height' | 'nominal'
  /**
   * DISPLAY-ONLY floor height (Corner0-frame metres) for the clean floor view:
   * 0 (the Corner0 plane) when the head heights look like a standing eye
   * height above it, else the median head height minus the nominal eye height.
   * Recorded coordinates are never shifted by it.
   */
  floorY: number
  /** Illustrative travel direction (Unity yaw, radians, 0 = +Z), NaN when stationary. */
  travelYaw: Float32Array
  sampleRateHz: number
}

export const NOMINAL_EYE_HEIGHT = 1.6

/** See LapModel.floorY. */
export const displayFloorY = (medY: number, bodyFromData: boolean) => (bodyFromData || !Number.isFinite(medY) ? 0 : medY - NOMINAL_EYE_HEIGHT)

export function buildLapModel(
  session: Session,
  lap: Lap,
  track: TrackConfig | null,
  target: AlignedTarget | null,
  alignment: Alignment = NO_ALIGNMENT,
): LapModel {
  const a = lap.startIdx
  const b = lap.stopIdx + 1
  const n = b - a
  const raw = lapTime(session.elapsedS, lap)
  const t = new Float64Array(n)
  for (let i = 0; i < n; i++) t[i] = i ? Math.max(t[i - 1]!, raw[i]!) : raw[i]!
  const duration = n ? t[n - 1]! : 0
  const x = session.position.x.subarray(a, b)
  const y = session.position.y.subarray(a, b)
  const z = session.position.z.subarray(a, b)

  const overlay = summarizeLapOverlay(session.overlay, lap, t)
  const events: LapEvent[] = session.overlay.events
    .filter((e) => e.sampleIndex >= a && e.sampleIndex < b)
    .map((e) => ({ ...e, lapT: t[e.sampleIndex - a]! }))

  const view = { ...alignSeries(alignment, x, z), aligned: alignment.enabled, alignment }
  const reference = track ? closestReference(x, z, track.corners) : null
  const refStats = reference ? finiteStats(reference.dist) : null
  const alignedReference = track && alignment.enabled ? closestReference(view.x, view.z, track.corners) : null
  const alignedStats = alignedReference ? finiteStats(alignedReference.dist) : null

  let legacyDeviation: Float64Array | null = null
  let legacyMasked = 0
  if (session.legacyDeviation) {
    legacyDeviation = session.legacyDeviation.slice(a, b)
    for (let i = 0; i < n; i++) {
      if (legacyDeviation[i]! < 0) {
        legacyDeviation[i] = Number.NaN
        legacyMasked++
      }
    }
  }

  let lapTarget: LapModel['target'] = null
  if (target) {
    const tx = target.series.x.subarray(a, b), ty = target.series.y.subarray(a, b), tz = target.series.z.subarray(a, b)
    let covered = 0
    for (let i = 0; i < n; i++) if (Number.isFinite(tx[i]!) && Number.isFinite(ty[i]!) && Number.isFinite(tz[i]!)) covered++
    // The capsule was logged in the same frame, so the same display alignment applies.
    const tv = alignSeries(alignment, tx, tz)
    lapTarget = { x: tx, y: ty, z: tz, vx: tv.x, vz: tv.z, covered, label: target.label, origin: target.origin }
  }

  let simulated: Float64Array | null = null
  let simulatedError: string | null = null
  if (track) {
    try {
      simulated = constantSpeedCapsule(t, track.corners)
    } catch (e) {
      simulatedError = (e as Error).message
    }
  }

  const dts: number[] = []
  for (let i = 1; i < n; i++) dts.push(t[i]! - t[i - 1]!)
  const medDt = median(dts)
  const gapThreshold = Math.max(0.5, (Number.isFinite(medDt) ? medDt : 0.05) * 8)
  const gaps: Interval[] = []
  for (let i = 1; i < n; i++) if (t[i]! - t[i - 1]! > gapThreshold) gaps.push([t[i - 1]!, t[i]!])
  // Raw positions: a rigid diagnostic alignment cannot change speed anyway.
  const kinematics = computeKinematics(t, x, z, { gapThresholdS: gapThreshold })

  const bounds: Bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity }
  // Display bounds: what is drawn (aligned when the diagnostic is on).
  for (let i = 0; i < n; i++) {
    bounds.minX = Math.min(bounds.minX, view.x[i]!); bounds.maxX = Math.max(bounds.maxX, view.x[i]!)
    bounds.minY = Math.min(bounds.minY, y[i]!); bounds.maxY = Math.max(bounds.maxY, y[i]!)
    bounds.minZ = Math.min(bounds.minZ, view.z[i]!); bounds.maxZ = Math.max(bounds.maxZ, view.z[i]!)
  }
  if (track) {
    for (const [cx, cz] of track.corners) {
      bounds.minX = Math.min(bounds.minX, cx); bounds.maxX = Math.max(bounds.maxX, cx)
      bounds.minZ = Math.min(bounds.minZ, cz); bounds.maxZ = Math.max(bounds.maxZ, cz)
    }
    bounds.minY = Math.min(bounds.minY, 0)
  }

  const medY = median(y)
  const bodyFromData = Number.isFinite(medY) && medY >= 1.1 && medY <= 2.1
  const travelYaw = travelHeading(t, view.x, view.z)

  return {
    format: 'legacy',
    track,
    sessionT0: session.elapsedS[a]! - session.elapsedS[0]!,
    v1: null,
    lap,
    i0: a,
    n,
    t,
    duration,
    clockS: session.clockS.subarray(a, b),
    line: session.line.subarray(a, b),
    x,
    y,
    z,
    view,
    rawExtent: extentOf(x, y, z),
    state: session.overlay.state.subarray(a, b),
    configIndex: session.overlay.configIndex.subarray(a, b),
    uncertain: session.overlay.uncertain.subarray(a, b),
    overlay,
    events,
    reference,
    refStats,
    alignedReference,
    alignedStats,
    distance: session.distance ? session.distance.subarray(a, b) : null,
    legacyDeviation,
    legacyMasked,
    pitch: session.pitch ? session.pitch.subarray(a, b) : null,
    yaw: session.yaw ? session.yaw.subarray(a, b) : null,
    roll: session.roll ? session.roll.subarray(a, b) : null,
    target: lapTarget,
    simulated,
    simulatedError,
    quaternion: session.quaternion ? session.quaternion.xyzw.subarray(a * 4, b * 4) : null,
    gaps,
    kinematics,
    speedStats: finiteStats(kinematics.speed),
    bounds,
    bodyEyeHeight: bodyFromData ? medY : NOMINAL_EYE_HEIGHT,
    bodyHeightFrom: bodyFromData ? 'median-head-height' : 'nominal',
    floorY: displayFloorY(medY, bodyFromData),
    travelYaw,
    sampleRateHz: Number.isFinite(medDt) && medDt > 0 ? 1 / medDt : Number.NaN,
  }
}

/**
 * Illustrative facing: direction of horizontal travel over a ±0.4 s window.
 * NaN where the head moved less than 5 cm, so the
 * caller can hold the previous heading. Never used for any metric.
 */
export function travelHeading(t: Float64Array, x: Float64Array, z: Float64Array): Float32Array {
  const n = t.length
  const out = new Float32Array(n).fill(Number.NaN)
  let lo = 0
  let hi = 0
  for (let i = 0; i < n; i++) {
    while (lo < i && t[i]! - t[lo]! > 0.4) lo++
    while (hi < n - 1 && t[hi + 1]! - t[i]! <= 0.4) hi++
    const dx = x[hi]! - x[lo]!
    const dz = z[hi]! - z[lo]!
    if (Math.hypot(dx, dz) > 0.05) out[i] = Math.atan2(dx, dz)
  }
  let last = Number.NaN
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(out[i]!)) last = out[i]!
    else out[i] = last
  }
  return out
}

/** Session-wide overview for the recording strip. */
export interface SessionOverview {
  duration: number
  activeIntervals: Interval[]
  unknownIntervals: Interval[]
  uncertainIntervals: Interval[]
  laps: { lap: Lap; t0: number; t1: number }[]
}

export function buildSessionOverview(session: Session, laps: Lap[]): SessionOverview {
  const t = session.elapsedS
  return {
    duration: t[session.n - 1]! - t[0]!,
    activeIntervals: stateIntervals(t, session.overlay.state, (v) => v === 1),
    unknownIntervals: stateIntervals(t, session.overlay.state, (v) => v === -1),
    uncertainIntervals: stateIntervals(t, session.overlay.uncertain, (v) => v === 1),
    laps: laps.map((lap) => ({ lap, t0: t[lap.startIdx]!, t1: t[lap.stopIdx]! })),
  }
}

/** Session-wide overview for a labchase_replay_v1 session (times relative to its first record). */
export function buildV1Overview(session: V1Session): SessionOverview {
  const base = session.t0
  const shift = (iv: Interval[]) => iv.map(([a, b]) => [a - base, b - base] as Interval)
  return {
    duration: session.t1 - base,
    activeIntervals: shift(stepIntervals(session.overlay.enabled, session.t0, session.t1, (v) => v === 1)),
    unknownIntervals: shift(stepIntervals(session.overlay.enabled, session.t0, session.t1, (v) => v === -1)),
    uncertainIntervals: [],
    laps: session.laps.map((l) => ({ lap: v1LapToLap(l), t0: l.t0 - base, t1: l.t1 - base })),
  }
}
