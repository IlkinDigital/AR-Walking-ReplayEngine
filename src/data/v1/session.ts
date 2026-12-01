/**
 * Assemble a labchase_replay_v1 session from its (up to) four CSV files and
 * validate it. All files share one session-scoped monotonic time base,
 * `elapsed_s`, which is the canonical replay clock.
 */
import { median } from '../numeric'
import type { QcMessage } from '../types'
import { isFiniteQuat, quatLength, type Vec3 } from '../../geometry/quat'
import { buildColliderSets, buildLapGeometries, isUnitScale, type ColliderSet, type LapGeometry } from './geometry'
import { buildOverlayTimeline, ConfigRegistry, type OverlayEventInput, type OverlayTimeline, type Tri, type V1OverlayConfig } from './overlay'
import { EVENT_TYPES, FILE_NAMES, LAP_END_VALUES, type FileKind } from './schema'
import { boolCol, numCol, orderByTime, readTable, selectRows, strCol, V1ImportError, type FileDiagnostic, type Table } from './table'

export interface V1FileInput {
  kind: FileKind
  fileName: string
  text: string
  byteSize: number
}

export interface PoseSeries {
  x: Float64Array
  y: Float64Array
  z: Float64Array
  /** Interleaved unit quaternions x,y,z,w; NaN where missing or degenerate. */
  q: Float64Array
}

export interface V1Samples {
  n: number
  line: Int32Array
  t: Float64Array
  utc: string[]
  lapId: Int32Array
  sampleIndex: Float64Array
  unityFrame: Float64Array
  sampleDt: Float64Array
  lapRunning: Int8Array
  /** 0 tracked, 1 not_tracked, 2 unknown. */
  tracking: Uint8Array
  head: PoseSeries
  headWorld: PoseSeries
  capsule: PoseSeries
  capsuleWorld: PoseSeries
  corner0: PoseSeries & { sx: Float64Array; sy: Float64Array; sz: Float64Array }
  capsuleSpeed: Float64Array
  capsuleCommanded: Float64Array
  waypoint: Float64Array
  returning: Int8Array
  targetFace: { x: Float64Array; y: Float64Array; z: Float64Array }
  distance: Float64Array
  targetYaw: Float64Array
  targetPitch: Float64Array
  overlay: { enabled: Int8Array; active: Int8Array; flashing: Int8Array; config: Int16Array }
  present: Set<string>
  stats: { medianDtS: number; effectiveHz: number; gapThresholdS: number; gaps: number; maxGapS: number; maxGapAtS: number }
}

export interface V1Event {
  /** Index in the chronologically sorted event list. */
  i: number
  line: number
  t: number
  utc: string
  unityFrame: number
  /** lap_id as recorded (-1 if missing). */
  lapId: number
  type: string
  known: boolean
  value: string
  details: string
  snap: { enabled: Tri; active: Tri; flashing: Tri; config: number }
}

export interface TrackMove {
  /** Session seconds of the first sample that moved beyond tolerance. */
  t: number
  maxShiftM: number
  maxTurnDeg: number
}

export type V1LapStatus = 'pre-lap' | 'completed' | 'aborted_manual' | 'aborted_restart' | 'aborted_app_closed' | 'aborted_other' | 'no-end-event'

export interface V1Lap {
  index: number
  lapId: number
  /** >1 when the same lap_id reappears after another lap (inconsistent ids). */
  part: number
  label: string
  /** Inclusive sample range. */
  startIdx: number
  stopIdx: number
  /** Segment span in session seconds: covers this lap_id's samples and its LAP_STARTED/LAP_ENDED events. */
  t0: number
  t1: number
  startedS: number | null
  endedS: number | null
  status: V1LapStatus
  endValue: string | null
}

export interface V1Session {
  kind: 'v1'
  sessionId: string
  label: string
  synthetic: boolean
  files: { kind: FileKind; fileName: string; byteSize: number; rows: number; status: 'loaded' | 'missing' | 'rejected'; reason?: string }[]
  samples: V1Samples
  events: V1Event[]
  configs: V1OverlayConfig[]
  overlay: OverlayTimeline
  laps: V1Lap[]
  geometry: Map<number, LapGeometry>
  colliders: Map<number, ColliderSet>
  /** Per lap index: first time Corner0 moved away from its lap-start snapshot while the lap ran. */
  trackMoves: Map<number, TrackMove>
  has: { events: boolean; corners: boolean; colliders: boolean }
  /** Session time span (seconds of elapsed_s) covered by samples and events. */
  t0: number
  t1: number
  messages: QcMessage[]
  /** What the parser saw in each file (header, rows, session ids), for diagnostics. */
  diagnostics: FileDiagnostic[]
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`

function pose(t: Table, p: string, quatPrefix = p): PoseSeries {
  const n = t.n
  const qx = numCol(t, `${quatPrefix}_qx`), qy = numCol(t, `${quatPrefix}_qy`), qz = numCol(t, `${quatPrefix}_qz`), qw = numCol(t, `${quatPrefix}_qw`)
  const q = new Float64Array(n * 4)
  for (let i = 0; i < n; i++) {
    const l = Math.hypot(qx[i]!, qy[i]!, qz[i]!, qw[i]!)
    const ok = Number.isFinite(l) && l > 1e-6
    q[i * 4] = ok ? qx[i]! / l : Number.NaN
    q[i * 4 + 1] = ok ? qy[i]! / l : Number.NaN
    q[i * 4 + 2] = ok ? qz[i]! / l : Number.NaN
    q[i * 4 + 3] = ok ? qw[i]! / l : Number.NaN
  }
  return { x: numCol(t, `${p}_x`), y: numCol(t, `${p}_y`), z: numCol(t, `${p}_z`), q }
}

/** Quaternion quality: how many are missing/degenerate and how many deviate from unit length. */
function quatQuality(t: Table, prefix: string) {
  const qx = numCol(t, `${prefix}_qx`), qy = numCol(t, `${prefix}_qy`), qz = numCol(t, `${prefix}_qz`), qw = numCol(t, `${prefix}_qw`)
  let invalid = 0, unnormalized = 0, worst = 0
  const tmp = [0, 0, 0, 0]
  for (let i = 0; i < t.n; i++) {
    tmp[0] = qx[i]!; tmp[1] = qy[i]!; tmp[2] = qz[i]!; tmp[3] = qw[i]!
    if (!isFiniteQuat(tmp)) {
      invalid++
      continue
    }
    const l = quatLength(tmp)
    if (!(l > 1e-6)) invalid++
    else if (Math.abs(l - 1) > 0.01) {
      unnormalized++
      worst = Math.max(worst, Math.abs(l - 1))
    }
  }
  return { invalid, unnormalized, worst }
}

function parseSamples(t: Table, registry: ConfigRegistry, messages: QcMessage[]): V1Samples {
  // Duplicate sample_index within a lap: keep the first occurrence. The Quest
  // recorder restarts sample_index at 0 on every LAP_STARTED, so the key is
  // (lap_id, sample_index), never sample_index alone.
  const sIdx = numCol(t, 'sample_index')
  const sLap = numCol(t, 'lap_id')
  if (t.present.has('sample_index')) {
    const seen = new Set<string>()
    const keep: number[] = []
    let dup = 0
    for (let i = 0; i < t.n; i++) {
      const idx = sIdx[i]!
      if (Number.isFinite(idx)) {
        const k = `${sLap[i]}:${idx}`
        if (seen.has(k)) {
          dup++
          continue
        }
        seen.add(k)
      }
      keep.push(i)
    }
    if (dup) {
      t = selectRows(t, keep)
      messages.push({ level: 'warn', code: 'samples.duplicate', file: t.fileName, text: `Removed ${plural(dup, 'duplicate sample')} (sample_index repeated within the same lap_id); the first occurrence of each was kept.` })
    }
  }
  const n = t.n
  if (!n) throw new V1ImportError('samples.csv has no rows with a valid elapsed_s.')
  const time = numCol(t, 'elapsed_s')

  // Rows without a head position are kept on the timeline but are not drawable.
  const hx = numCol(t, 'head_corner0_x'), hy = numCol(t, 'head_corner0_y'), hz = numCol(t, 'head_corner0_z')
  let noHead = 0
  for (let i = 0; i < n; i++) if (!(Number.isFinite(hx[i]!) && Number.isFinite(hy[i]!) && Number.isFinite(hz[i]!))) noHead++
  if (noHead) messages.push({ level: 'warn', code: 'samples.no-head', file: t.fileName, text: `${plural(noHead, 'sample')} have no Corner0-relative head position. The replay does not interpolate through them.` })
  if (noHead === n) throw new V1ImportError('No sample in samples.csv has a Corner0-relative head position.')

  // Duplicate timestamps with distinct sample indices.
  let dupT = 0
  for (let i = 1; i < n; i++) if (time[i] === time[i - 1]) dupT++
  if (dupT) messages.push({ level: 'info', code: 'samples.duplicate-time', file: t.fileName, text: `${plural(dupT, 'sample')} share an elapsed_s with the previous sample. Both are kept; playback shows the later one at that instant.` })

  // lap_id must be an integer; must not decrease over time.
  const lapRaw = numCol(t, 'lap_id')
  const lapId = new Int32Array(n)
  let badLap = 0, backLap = 0
  let prevLap = -Infinity
  for (let i = 0; i < n; i++) {
    const v = lapRaw[i]!
    if (!Number.isInteger(v) || v < 0) {
      badLap++
      lapId[i] = i ? lapId[i - 1]! : 0
    } else lapId[i] = v
    if (lapId[i]! < prevLap) backLap++
    prevLap = Math.max(prevLap, lapId[i]!)
  }
  if (badLap) messages.push({ level: 'warn', code: 'laps.bad-id', file: t.fileName, text: `${plural(badLap, 'sample')} have a missing or non-integer lap_id and were assigned to the preceding lap.` })
  if (backLap) messages.push({ level: 'error', code: 'laps.id-decreases', file: t.fileName, text: `lap_id decreases ${plural(backLap, 'time')} over time. Lap segments are split where this happens.` })

  // Tracking state.
  const trackingRaw = strCol(t, 'tracking_state')
  const tracking = new Uint8Array(n)
  let notTracked = 0, unknownTracking = 0, oddTracking = ''
  for (let i = 0; i < n; i++) {
    const s = trackingRaw[i]!
    if (s === 'tracked') tracking[i] = 0
    else if (s === 'not_tracked') {
      tracking[i] = 1
      notTracked++
    } else {
      tracking[i] = 2
      unknownTracking++
      if (s && s !== 'unknown' && !oddTracking) oddTracking = s
    }
  }
  if (notTracked) messages.push({ level: 'warn', code: 'tracking.lost', file: t.fileName, text: `Headset tracking was lost for ${plural(notTracked, 'sample')} (tracking_state = not_tracked). Those poses are drawn as untracked and are excluded from derived metrics.` })
  if (unknownTracking) messages.push({ level: 'info', code: 'tracking.unknown', file: t.fileName, text: `${plural(unknownTracking, 'sample')} have tracking_state unknown or missing${oddTracking ? ` (e.g. "${oddTracking}")` : ''}.` })

  // Quaternion quality.
  for (const [prefix, what] of [['head_corner0', 'Head (Corner0)'], ['capsule_corner0', 'Capsule (Corner0)'], ['head_world', 'Head (world)']] as const) {
    if (!t.present.has(`${prefix}_qw`)) continue
    const q = quatQuality(t, prefix)
    if (q.unnormalized) messages.push({ level: 'warn', code: 'quat.unnormalized', file: t.fileName, text: `${what} quaternion deviates from unit length by more than 1% in ${plural(q.unnormalized, 'sample')} (worst ${(q.worst * 100).toFixed(1)}%). Values are normalised for display.` })
    if (q.invalid) messages.push({ level: prefix === 'head_corner0' ? 'warn' : 'info', code: 'quat.invalid', file: t.fileName, text: `${what} quaternion is missing or degenerate in ${plural(q.invalid, 'sample')}.` })
  }

  // Overlay snapshots.
  const fov = numCol(t, 'overlay_fov'), period = numCol(t, 'overlay_flash_period_s')
  const aspect = strCol(t, 'overlay_aspect'), eye = strCol(t, 'overlay_eye'), screen = strCol(t, 'overlay_screen')
  const config = new Int16Array(n)
  for (let i = 0; i < n; i++) config[i] = registry.index(fov[i]!, aspect[i]!, eye[i]!, screen[i]!, period[i]!)

  // Sampling statistics: real timestamps, never an assumed 50 Hz.
  const dts: number[] = []
  for (let i = 1; i < n; i++) dts.push(time[i]! - time[i - 1]!)
  const medianDtS = median(dts)
  const gapThresholdS = Math.max(0.1, 5 * (Number.isFinite(medianDtS) ? medianDtS : 0.02))
  let gaps = 0, maxGapS = 0, maxGapAtS = Number.NaN
  for (let i = 1; i < n; i++) {
    const d = time[i]! - time[i - 1]!
    if (d > gapThresholdS) gaps++
    if (d > maxGapS) {
      maxGapS = d
      maxGapAtS = time[i - 1]!
    }
  }
  const span = time[n - 1]! - time[0]!
  const effectiveHz = span > 0 ? (n - 1) / span : Number.NaN
  if (gaps) messages.push({ level: 'warn', code: 'samples.gaps', file: t.fileName, text: `${plural(gaps, 'sample gap')} longer than ${(gapThresholdS * 1000).toFixed(0)} ms (longest ${maxGapS.toFixed(3)} s at ${maxGapAtS.toFixed(2)} s). Playback does not interpolate across them.` })
  if (Number.isFinite(effectiveHz) && (effectiveHz < 40 || effectiveHz > 60)) {
    messages.push({ level: 'info', code: 'samples.rate', file: t.fileName, text: `Effective sampling rate is ${effectiveHz.toFixed(1)} Hz (50 Hz requested). Real timestamps are used throughout.` })
  }

  // Corner0 scale: Corner0-relative values are metres only at unit scale.
  const sx = numCol(t, 'corner0_world_scale_x'), sy = numCol(t, 'corner0_world_scale_y'), sz = numCol(t, 'corner0_world_scale_z')
  let nonUnit = 0
  for (let i = 0; i < n; i++) {
    const s: Vec3 = [sx[i]!, sy[i]!, sz[i]!]
    if (s.every(Number.isFinite) && !isUnitScale(s)) nonUnit++
  }
  if (nonUnit) messages.push({ level: 'warn', code: 'frame.scale', file: t.fileName, text: `Corner0 world scale is not 1 in ${plural(nonUnit, 'sample')}. Corner0-relative coordinates are then scaled local units, not metres.` })

  return {
    n,
    line: t.line,
    t: time,
    utc: strCol(t, 'utc_iso'),
    lapId,
    sampleIndex: numCol(t, 'sample_index'),
    unityFrame: numCol(t, 'unity_frame'),
    sampleDt: numCol(t, 'sample_dt_s'),
    lapRunning: boolCol(t, 'lap_running'),
    tracking,
    head: pose(t, 'head_corner0'),
    headWorld: pose(t, 'head_world'),
    capsule: pose(t, 'capsule_corner0'),
    capsuleWorld: pose(t, 'capsule_world'),
    corner0: { ...pose(t, 'corner0_world'), sx, sy, sz },
    capsuleSpeed: numCol(t, 'capsule_measured_speed_mps'),
    capsuleCommanded: numCol(t, 'capsule_commanded_speed_mps'),
    waypoint: numCol(t, 'capsule_waypoint_index'),
    returning: boolCol(t, 'capsule_returning_to_start'),
    targetFace: { x: numCol(t, 'target_face_corner0_x'), y: numCol(t, 'target_face_corner0_y'), z: numCol(t, 'target_face_corner0_z') },
    distance: numCol(t, 'head_capsule_distance_m'),
    targetYaw: numCol(t, 'target_relative_yaw_deg'),
    targetPitch: numCol(t, 'target_relative_pitch_deg'),
    overlay: { enabled: boolCol(t, 'overlay_enabled'), active: boolCol(t, 'overlay_gameobject_active'), flashing: boolCol(t, 'overlay_flashing'), config },
    present: t.present,
    stats: { medianDtS, effectiveHz, gapThresholdS, gaps, maxGapS, maxGapAtS },
  }
}

function parseEvents(t: Table, registry: ConfigRegistry, messages: QcMessage[]): V1Event[] {
  const time = numCol(t, 'elapsed_s')
  const lap = numCol(t, 'lap_id')
  const type = strCol(t, 'event_type')
  const value = strCol(t, 'event_value')
  const details = strCol(t, 'details')
  const utc = strCol(t, 'utc_iso')
  const frame = numCol(t, 'unity_frame')
  const en = boolCol(t, 'overlay_enabled'), ac = boolCol(t, 'overlay_gameobject_active'), fl = boolCol(t, 'overlay_flashing')
  const fov = numCol(t, 'overlay_fov'), period = numCol(t, 'overlay_flash_period_s')
  const aspect = strCol(t, 'overlay_aspect'), eye = strCol(t, 'overlay_eye'), screen = strCol(t, 'overlay_screen')
  const known = new Set<string>(EVENT_TYPES)
  const unknownTypes = new Set<string>()
  const out: V1Event[] = []
  for (let i = 0; i < t.n; i++) {
    const ty = type[i]!
    if (!known.has(ty)) unknownTypes.add(ty || '(empty)')
    out.push({
      i,
      line: t.line[i]!,
      t: time[i]!,
      utc: utc[i]!,
      unityFrame: frame[i]!,
      lapId: Number.isInteger(lap[i]!) ? lap[i]! : -1,
      type: ty,
      known: known.has(ty),
      value: value[i]!,
      details: details[i]!,
      snap: {
        enabled: en[i]! as Tri,
        active: ac[i]! as Tri,
        flashing: fl[i]! as Tri,
        // PHOTON_COMMAND settings may be pending, so they never register an applied configuration.
        config: ty === 'PHOTON_COMMAND' ? -1 : registry.index(fov[i]!, aspect[i]!, eye[i]!, screen[i]!, period[i]!),
      },
    })
  }
  if (unknownTypes.size) messages.push({ level: 'info', code: 'events.unknown-type', file: t.fileName, text: `Unrecognised event types are listed but not interpreted: ${[...unknownTypes].slice(0, 5).join(', ')}.` })
  return out
}

const STATUS_OF: Record<string, V1LapStatus> = {
  completed: 'completed',
  aborted_manual: 'aborted_manual',
  aborted_restart: 'aborted_restart',
  aborted_app_closed: 'aborted_app_closed',
}

export const LAP_STATUS_LABEL: Record<V1LapStatus, string> = {
  'pre-lap': 'before first lap',
  completed: 'completed',
  aborted_manual: 'aborted (manual)',
  aborted_restart: 'aborted (restart)',
  aborted_app_closed: 'aborted (app closed)',
  aborted_other: 'aborted',
  'no-end-event': 'no LAP_ENDED event',
}

export const isAborted = (s: V1LapStatus) => s.startsWith('aborted')

function buildLaps(s: V1Samples, events: V1Event[], hasEvents: boolean, messages: QcMessage[]): V1Lap[] {
  const laps: V1Lap[] = []
  const parts = new Map<number, number>()
  let a = 0
  for (let i = 1; i <= s.n; i++) {
    if (i < s.n && s.lapId[i] === s.lapId[a]) continue
    const id = s.lapId[a]!
    const part = (parts.get(id) ?? 0) + 1
    parts.set(id, part)
    laps.push({ index: laps.length, lapId: id, part, label: '', startIdx: a, stopIdx: i - 1, t0: s.t[a]!, t1: s.t[i - 1]!, startedS: null, endedS: null, status: id === 0 ? 'pre-lap' : 'no-end-event', endValue: null })
    a = i
  }
  const repeated = [...parts].filter(([, p]) => p > 1).map(([id]) => id)
  if (repeated.length) messages.push({ level: 'error', code: 'laps.non-contiguous', text: `lap_id ${repeated.join(', ')} reappear${repeated.length === 1 ? 's' : ''} after a different lap; each run is shown as a separate part.` })

  const byId = new Map<number, V1Lap[]>()
  for (const l of laps) byId.set(l.lapId, [...(byId.get(l.lapId) ?? []), l])

  for (const e of events) {
    if (e.type !== 'LAP_STARTED' && e.type !== 'LAP_ENDED') continue
    const cands = byId.get(e.lapId)
    if (!cands) {
      messages.push({ level: 'warn', code: 'laps.event-without-samples', file: 'events.csv', line: e.line, text: `${e.type} for lap ${e.lapId} at ${e.t.toFixed(3)} s, but samples.csv has no samples for that lap (recording interrupted or partially written?).` })
      continue
    }
    // The part whose span is closest in time.
    const lap = cands.reduce((best, l) => (Math.abs(e.t - (l.t0 + l.t1) / 2) < Math.abs(e.t - (best.t0 + best.t1) / 2) ? l : best))
    if (e.type === 'LAP_STARTED') {
      if (lap.startedS !== null) messages.push({ level: 'warn', code: 'laps.duplicate-start', file: 'events.csv', line: e.line, text: `Lap ${e.lapId} has more than one LAP_STARTED; the first is used.` })
      else lap.startedS = e.t
    } else {
      if (lap.endedS !== null) {
        messages.push({ level: 'warn', code: 'laps.duplicate-end', file: 'events.csv', line: e.line, text: `Lap ${e.lapId} has more than one LAP_ENDED; the first is used.` })
        continue
      }
      lap.endedS = e.t
      lap.endValue = e.value
      lap.status = STATUS_OF[e.value] ?? 'aborted_other'
      if (!STATUS_OF[e.value]) messages.push({ level: 'warn', code: 'laps.end-value', file: 'events.csv', line: e.line, text: `LAP_ENDED for lap ${e.lapId} has an unrecognised value "${e.value}" (expected ${LAP_END_VALUES.join(', ')}); treated as aborted.` })
    }
  }

  for (const l of laps) {
    if (l.startedS !== null) l.t0 = Math.min(l.t0, l.startedS)
    if (l.endedS !== null) l.t1 = Math.max(l.t1, l.endedS)
    const name = l.lapId === 0 ? 'Pre-lap' : `Lap ${l.lapId}`
    l.label = l.part > 1 ? `${name} (part ${l.part})` : name
    if (!hasEvents || l.lapId === 0) continue
    if (l.startedS === null) messages.push({ level: 'warn', code: 'laps.no-start', text: `${l.label} has samples but no LAP_STARTED event.` })
    if (l.endedS === null) messages.push({ level: 'warn', code: 'laps.no-end', text: `${l.label} has no LAP_ENDED event (recording interrupted?). Its status is unknown.` })
  }
  // A segment runs until the next one starts, so idle time, pauses and their events belong to it.
  for (let k = 0; k + 1 < laps.length; k++) laps[k]!.t1 = Math.max(laps[k]!.t1, laps[k + 1]!.t0)
  const lastEvent = events.length ? events[events.length - 1]!.t : -Infinity
  if (laps.length) laps[laps.length - 1]!.t1 = Math.max(laps[laps.length - 1]!.t1, lastEvent)
  // Without events.csv the samples' lap_running flag is the only completion hint.
  if (!hasEvents) messages.push({ level: 'warn', code: 'laps.no-events', text: 'No events.csv: lap start/end times and completed/aborted status are unavailable. Laps are segmented by lap_id only.' })
  return laps
}

function lapIndexAt(laps: V1Lap[], t: number): number {
  // Last lap whose segment starts at or before t.
  let k = -1
  for (const l of laps) if (l.t0 <= t + 1e-9) k = l.index
  return k
}

/**
 * Build a session from parsed file inputs. Throws V1ImportError when
 * samples.csv is unusable; every other problem becomes a message.
 */
export function buildV1Session(inputs: V1FileInput[], opts: { label?: string; synthetic?: boolean } = {}): V1Session {
  const messages: QcMessage[] = []
  const byKind = new Map<FileKind, V1FileInput>()
  for (const f of inputs) {
    if (byKind.has(f.kind)) throw new V1ImportError(`More than one ${FILE_NAMES[f.kind]} was provided (${byKind.get(f.kind)!.fileName}, ${f.fileName}). Import one session at a time.`, 'duplicate-file')
    byKind.set(f.kind, f)
  }
  const samplesIn = byKind.get('samples')
  if (!samplesIn) throw new V1ImportError('samples.csv is required. The other three files are optional but strongly recommended.', 'missing-companion')

  const files: V1Session['files'] = []
  const diagnostics: FileDiagnostic[] = []
  const samplesRaw = readTable(samplesIn.text, 'samples', samplesIn.fileName, messages, samplesIn.byteSize)
  diagnostics.push(samplesRaw.diag)
  // readTable guarantees at least one non-empty session_id.
  if (samplesRaw.sessionIds.length > 1) {
    throw new V1ImportError(`${samplesIn.fileName} mixes sessions: ${samplesRaw.sessionIds.slice(0, 4).join(', ')}${samplesRaw.sessionIds.length > 4 ? `, … (${samplesRaw.sessionIds.length} in all)` : ''}. Import one session at a time.`, 'session-mismatch', diagnostics)
  }
  const samplesTable = orderByTime(samplesRaw, messages)
  const sessionId = samplesTable.sessionIds[0]!
  files.push({ kind: 'samples', fileName: samplesIn.fileName, byteSize: samplesIn.byteSize, rows: samplesTable.n, status: 'loaded' })

  const optional = (kind: Exclude<FileKind, 'samples'>): Table | null => {
    const f = byKind.get(kind)
    if (!f) {
      files.push({ kind, fileName: FILE_NAMES[kind], byteSize: 0, rows: 0, status: 'missing' })
      return null
    }
    try {
      const local: QcMessage[] = []
      let tbl = readTable(f.text, kind, f.fileName, local, f.byteSize)
      diagnostics.push(tbl.diag)
      if (!(tbl.sessionIds.length === 1 && tbl.sessionIds[0] === sessionId)) {
        const reason = `session_id ${tbl.sessionIds.join(', ')} does not match samples.csv (${sessionId})`
        files.push({ kind, fileName: f.fileName, byteSize: f.byteSize, rows: tbl.n, status: 'rejected', reason })
        messages.push({ level: 'error', code: 'session.mismatch', file: f.fileName, text: `${f.fileName} was not used: ${reason}.` })
        return null
      }
      if (kind === 'events') tbl = orderByTime(tbl, local)
      messages.push(...local)
      files.push({ kind, fileName: f.fileName, byteSize: f.byteSize, rows: tbl.n, status: 'loaded' })
      return tbl
    } catch (e) {
      const reason = (e as Error).message
      if (e instanceof V1ImportError) diagnostics.push(...e.diagnostics)
      files.push({ kind, fileName: f.fileName, byteSize: f.byteSize, rows: 0, status: 'rejected', reason })
      messages.push({ level: 'error', code: 'file.rejected', file: f.fileName, text: `${f.fileName} could not be used: ${reason}` })
      return null
    }
  }
  const eventsTable = optional('events')
  const cornersTable = optional('corners')
  const collidersTable = optional('colliders')
  const absent = files.filter((f) => f.status === 'missing').map((f) => f.fileName)
  if (absent.length && absent.length < 3) messages.push({ level: 'warn', code: 'import.missing-companions', text: `Not provided: ${absent.join(', ')}. The session opens without ${absent.length === 1 ? 'it' : 'them'}; the notes below say what is unavailable.` })

  const registry = new ConfigRegistry()
  const samples = parseSamples(samplesTable, registry, messages)
  const events = eventsTable ? parseEvents(eventsTable, registry, messages) : []
  events.forEach((e, i) => (e.i = i))

  const laps = buildLaps(samples, events, eventsTable !== null, messages)

  // Events must belong to the lap whose segment contains them.
  let mismatched = 0
  let example = ''
  for (const e of events) {
    const k = lapIndexAt(laps, e.t)
    if (k < 0 || e.lapId < 0) continue
    const lap = laps[k]!
    // An event logged at the boundary (e.g. LAP_STARTED) may precede the first sample of its lap.
    const next = laps[k + 1]
    const ok = lap.lapId === e.lapId || (next && next.lapId === e.lapId && Math.abs(next.t0 - e.t) < 0.25)
    if (!ok) {
      mismatched++
      if (!example) example = `${e.type} at ${e.t.toFixed(3)} s has lap_id ${e.lapId} but falls in ${lap.label}`
    }
  }
  if (mismatched) messages.push({ level: 'warn', code: 'events.lap-mismatch', file: 'events.csv', text: `${plural(mismatched, 'event')} carry a lap_id that does not match the lap at their time (${example}).` })

  if (eventsTable) {
    if (!events.some((e) => e.type === 'SESSION_STARTED')) messages.push({ level: 'info', code: 'events.no-session-start', file: 'events.csv', text: 'No SESSION_STARTED event.' })
    if (!events.some((e) => e.type === 'SESSION_ENDED')) messages.push({ level: 'warn', code: 'events.no-session-end', file: 'events.csv', text: 'No SESSION_ENDED event: the recording may have been interrupted.' })
  }

  const overlayInputs: OverlayEventInput[] = events.map((e) => ({ t: e.t, type: e.type, snap: e.snap, line: e.line }))
  const overlay = buildOverlayTimeline(overlayInputs, { t: samples.t, ...samples.overlay }, samples.stats.medianDtS, messages, eventsTable?.fileName)

  const geometry = buildLapGeometries(cornersTable, messages)
  if (cornersTable) {
    for (const l of laps) {
      if (l.lapId === 0 || l.part > 1) continue
      if (!geometry.has(l.lapId)) messages.push({ level: 'warn', code: 'corners.missing-lap', file: cornersTable.fileName, text: `${l.label} has no corner snapshot. Its track geometry is borrowed from the nearest lap and labelled as such.` })
    }
    for (const id of geometry.keys()) if (!laps.some((l) => l.lapId === id)) messages.push({ level: 'info', code: 'corners.orphan', file: cornersTable.fileName, text: `corners.csv has a snapshot for lap ${id}, which has no samples.` })
  } else {
    messages.push({ level: 'warn', code: 'corners.none', text: 'No corners.csv: the runtime track geometry is unknown. The track is not drawn unless you opt in to the nominal LabChase layout, which is labelled as configured, not recorded.' })
  }

  // Corner0 scale per lap: from the snapshot, else the lap's first sample.
  const scaleFor = (lapId: number): Vec3 | null => {
    const g = geometry.get(lapId)
    if (g?.corner0Pose && g.corner0Pose.scale.every(Number.isFinite)) return g.corner0Pose.scale
    const lap = laps.find((l) => l.lapId === lapId)
    if (lap) {
      const i = lap.startIdx
      const s: Vec3 = [samples.corner0.sx[i]!, samples.corner0.sy[i]!, samples.corner0.sz[i]!]
      if (s.every(Number.isFinite)) return s
    }
    return null
  }
  const colliders = buildColliderSets(collidersTable, scaleFor, messages)
  if (!collidersTable) messages.push({ level: 'info', code: 'colliders.none', text: 'No centerline_colliders.csv: the walking centerline cannot be reconstructed, so only distance to the capsule waypoint route is available.' })

  // Frame consistency: Corner0 pose × head_corner0 should reproduce head_world.
  frameConsistency(samples, messages)
  const trackMoves = detectTrackMoves(samples, laps, geometry, messages)

  const t0 = Math.min(samples.t[0]!, events.length ? events[0]!.t : Infinity)
  const t1 = Math.max(samples.t[samples.n - 1]!, events.length ? events[events.length - 1]!.t : -Infinity)

  const order = { error: 0, warn: 1, info: 2 } as const
  messages.sort((a, b) => order[a.level] - order[b.level])
  return {
    kind: 'v1',
    sessionId,
    label: opts.label ?? sessionId,
    synthetic: Boolean(opts.synthetic) || /synthetic/i.test(sessionId),
    files,
    samples,
    events,
    configs: registry.configs,
    overlay,
    laps,
    geometry,
    colliders,
    trackMoves,
    has: { events: eventsTable !== null, corners: cornersTable !== null, colliders: collidersTable !== null },
    t0,
    t1,
    messages,
    diagnostics,
  }
}

function frameConsistency(s: V1Samples, messages: QcMessage[]) {
  if (!s.present.has('head_world_x') || !s.present.has('corner0_world_qw')) return
  let checked = 0, bad = 0, worst = 0
  const step = Math.max(1, Math.floor(s.n / 2000))
  for (let i = 0; i < s.n; i += step) {
    const p: Vec3 = [s.corner0.x[i]!, s.corner0.y[i]!, s.corner0.z[i]!]
    const q = [s.corner0.q[i * 4]!, s.corner0.q[i * 4 + 1]!, s.corner0.q[i * 4 + 2]!, s.corner0.q[i * 4 + 3]!] as [number, number, number, number]
    const sc: Vec3 = [s.corner0.sx[i]!, s.corner0.sy[i]!, s.corner0.sz[i]!]
    const local: Vec3 = [s.head.x[i]!, s.head.y[i]!, s.head.z[i]!]
    const world: Vec3 = [s.headWorld.x[i]!, s.headWorld.y[i]!, s.headWorld.z[i]!]
    if (![...p, ...sc, ...local, ...world].every(Number.isFinite) || !isFiniteQuat(q)) continue
    // world ≈ p + R·(s ⊙ local)
    const v: Vec3 = [local[0] * sc[0], local[1] * sc[1], local[2] * sc[2]]
    const [x, y, z, w] = q
    const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0])
    const r: Vec3 = [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)]
    const d = Math.hypot(p[0] + r[0] - world[0], p[1] + r[1] - world[1], p[2] + r[2] - world[2])
    checked++
    if (d > 0.02) bad++
    worst = Math.max(worst, d)
  }
  if (bad) messages.push({ level: 'error', code: 'frame.inconsistent', file: 'samples.csv', text: `In ${bad} of ${checked} checked samples, Corner0 world pose × head_corner0 differs from head_world by more than 2 cm (worst ${worst.toFixed(3)} m). The Corner0-relative and world frames are not consistent.` })
  else if (checked) messages.push({ level: 'info', code: 'frame.consistent', file: 'samples.csv', text: `Corner0-relative and world head positions agree within 2 cm in all ${checked} checked samples.` })
}

/**
 * The geometry is snapshotted at lap start. If Corner0's recorded world pose
 * moves while the lap runs, the operator moved the virtual track mid-lap and
 * the snapshot no longer describes the whole lap.
 */
function detectTrackMoves(s: V1Samples, laps: V1Lap[], geometry: Map<number, LapGeometry>, messages: QcMessage[]): Map<number, TrackMove> {
  const out = new Map<number, TrackMove>()
  const POS_TOL = 0.01
  const ANG_TOL = 0.5
  for (const lap of laps) {
    const g = geometry.get(lap.lapId)
    const ref = g?.corner0Pose
    if (!ref || lap.part > 1) continue
    const a = lap.startedS ?? lap.t0
    const b = lap.endedS ?? lap.t1
    let first = Number.NaN, maxShift = 0, maxTurn = 0
    for (let i = lap.startIdx; i <= lap.stopIdx; i++) {
      const t = s.t[i]!
      if (t < a || t > b) continue
      const x = s.corner0.x[i]!, y = s.corner0.y[i]!, z = s.corner0.z[i]!
      if (!(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z))) continue
      const shift = Math.hypot(x - ref.position[0], y - ref.position[1], z - ref.position[2])
      const q = s.corner0.q
      const dot = Number.isFinite(q[i * 4]!) ? Math.abs(q[i * 4]! * ref.rotation[0] + q[i * 4 + 1]! * ref.rotation[1] + q[i * 4 + 2]! * ref.rotation[2] + q[i * 4 + 3]! * ref.rotation[3]) : 1
      const turn = (2 * Math.acos(Math.min(1, dot)) * 180) / Math.PI
      if ((shift > POS_TOL || turn > ANG_TOL) && Number.isNaN(first)) first = t
      maxShift = Math.max(maxShift, shift)
      maxTurn = Math.max(maxTurn, turn)
    }
    if (!Number.isNaN(first)) {
      out.set(lap.index, { t: first, maxShiftM: maxShift, maxTurnDeg: maxTurn })
      messages.push({ level: 'warn', code: 'track.moved', text: `${lap.label}: the virtual track (Corner0) moved during the lap, starting ${(first - a).toFixed(2)} s after lap start (up to ${maxShift.toFixed(3)} m, ${maxTurn.toFixed(1)}°). The lap-start corner snapshot may not describe the rest of the lap.` })
    }
  }
  return out
}
