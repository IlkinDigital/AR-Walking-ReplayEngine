/**
 * Strict data contracts for LabChase Quest recordings.
 *
 * Coordinates are kept exactly as recorded: Unity, left-handed, Corner0-relative
 * metres (Points[0].InverseTransformPoint of the main camera). Conversion to the
 * right-handed three.js scene happens only in geometry/coordinates.ts, never in
 * stored data.
 */

export type QcLevel = 'info' | 'warn' | 'error'

export interface QcMessage {
  level: QcLevel
  /** Stable machine-readable code, used for grouping and tests. */
  code: string
  text: string
  /** 1-based physical CSV line, when one specific line is responsible. */
  line?: number
  /** Source file, for multi-file (labchase_replay_v1) sessions. */
  file?: string
}

/** Canonical column names recognised in a Quest CSV. */
export const CANONICAL_COLUMNS = [
  'Time',
  'Distance',
  'Corner',
  'Flashing',
  'Start/Stop',
  'Position.x',
  'Position.y',
  'Position.z',
  'Pitch',
  'Yaw',
  'Roll',
  'Deviation',
] as const
export type CanonicalColumn = (typeof CANONICAL_COLUMNS)[number]

export const REQUIRED_COLUMNS: readonly CanonicalColumn[] = ['Time', 'Position.x', 'Position.y', 'Position.z']

/** One raw, header-aligned row as text, after trailing-comma cleanup. */
export interface RawQuestRow {
  /** 1-based physical line number in the source file. */
  line: number
  cells: string[]
}

export type OverlayOrientation = 'Square' | 'Horizontal' | 'Vertical'
export type OverlayEyes = 'Monocular' | 'Binocular'
/** Screen content type. UNSPECIFIED when the marker carries no BSOD/White prefix. */
export type OverlayScreen = 'BSOD' | 'WHITE' | 'NONE' | 'UNSPECIFIED'

export interface OverlayConfig {
  fov: number
  orientation: OverlayOrientation
  eyes: OverlayEyes
  screen: OverlayScreen
  /** Same text as the legacy Python label, e.g. "70° Square · Binocular · BSOD". */
  label: string
}

export type OverlayEventKind = 'on' | 'off' | 'undecoded'

/** One non-empty value in the Flashing column: an overlay-manager state change. */
export interface OverlayEvent {
  /** 1-based physical CSV line. */
  line: number
  /** Index of the first valid sample at or after this event. n if none follows. */
  sampleIndex: number
  /** Absolute Quest clock seconds of the event row, if its Time cell was valid. */
  clockS: number | null
  raw: string
  kind: OverlayEventKind
  /** Index into Session.overlay.configs, or -1 for an undecoded marker. */
  configIndex: number
  /** True when the row itself had no valid position and was dropped. */
  onDroppedRow: boolean
}

/** Overlay-manager state per sample: -1 = no decodable state yet, 0 = off, 1 = on. */
export type OverlayStateCode = -1 | 0 | 1

export interface OverlayStream {
  configs: OverlayConfig[]
  events: OverlayEvent[]
  /** Per sample: index into configs, -1 if no config known yet. */
  configIndex: Int16Array
  /** Per sample: -1 unknown, 0 off, 1 on (carried forward over the full CSV). */
  state: Int8Array
  /** Per sample: 1 if an undecodable marker occurred after the last decoded one. */
  uncertain: Uint8Array
}

export type LapMarker = 'start' | 'stop' | ''

export interface Lap {
  index: number
  label: string
  /** Inclusive sample indices into the session arrays. */
  startIdx: number
  stopIdx: number
  complete: boolean
  /** Legacy reasons; 'v1' = lap from a labchase_replay_v1 session (see V1Lap.status). */
  endReason: 'stop' | 'repeated-start' | 'end-of-file' | 'no-markers' | 'v1'
}

export interface Vec3Series {
  x: Float64Array
  y: Float64Array
  z: Float64Array
}

/** Optional head orientation, only when explicitly recorded as a quaternion. */
export interface QuaternionSeries {
  /** Interleaved x,y,z,w per sample, normalised; NaN where missing. */
  xyzw: Float64Array
  columns: [string, string, string, string]
}

export interface SessionSource {
  fileName: string
  byteSize: number
  /** True for the built-in generator or a file whose name says SYNTHETIC. */
  synthetic: boolean
}

export interface Session {
  source: SessionSource
  /** Header as written in the file, trailing empties removed. */
  header: string[]
  /** Canonical name -> header column index, after reported alias mapping. */
  columns: Partial<Record<CanonicalColumn, number>>
  /** Number of valid samples (rows with valid time and full position). */
  n: number
  /** 1-based physical CSV line of each sample. */
  line: Int32Array
  /** Time cell text as recorded. */
  timeText: string[]
  /** Absolute seconds since Quest midnight, rollover-unwrapped. */
  clockS: Float64Array
  /** Seconds since the first valid sample. */
  elapsedS: Float64Array
  /** Headset camera position, Corner0-relative metres (Points[0].InverseTransformPoint), exactly as recorded. */
  position: Vec3Series
  /** Recorded scalars; NaN where missing or the column is absent. */
  distance: Float64Array | null
  legacyDeviation: Float64Array | null
  /** As labelled in the CSV. See MIGRATION_NOTES: likely target-relative, not absolute. */
  pitch: Float64Array | null
  yaw: Float64Array | null
  roll: Float64Array | null
  cornerText: string[] | null
  lapMarker: LapMarker[]
  overlay: OverlayStream
  /** Capsule/target positions recorded inside the Quest CSV itself (rare). */
  inlineTarget: { series: Vec3Series; prefix: string } | null
  quaternion: QuaternionSeries | null
  stats: {
    medianDtS: number
    maxGapS: number
    maxGapAtS: number
    nonMonotonic: number
  }
  warnings: QcMessage[]
}

/**
 * 'canonical' = the built-in LabChase track; 'custom' = a per-session override;
 * 'recorded' = runtime corners snapshotted by the Quest app at lap start (v1).
 */
export type TrackSource = 'canonical' | 'custom' | 'recorded'

export interface TrackConfig {
  /** Four [x, z] waypoints in Path.Points order, Corner0-relative metres. */
  corners: [number, number][]
  source: TrackSource
  note?: string
  /** Recorded corner heights (Corner0-relative), when known. */
  cornerY?: number[]
  /** Recorded corner names, when known. */
  cornerNames?: string[]
  /** Recorded capsule start (Corner0-relative x, y, z); null = not recorded. */
  capsuleStart?: [number, number, number] | null
  /** Travel direction for route arrows; null = unknown (no arrows drawn). */
  direction?: 'clockwise' | 'counter-clockwise' | null
  /** How the direction is known. */
  directionFrom?: 'configured' | 'recorded-capsule-path'
  /** v1: lap whose snapshot this is, and whether it was borrowed from another lap. */
  lapId?: number
  borrowedFromLap?: number | null
}

export type TargetOrigin = 'recorded-inline' | 'recorded-file' | 'recorded-v1'

/** A capsule/target position series aligned to the Quest session samples. */
export interface AlignedTarget {
  origin: TargetOrigin
  label: string
  /** Same length as the session; NaN outside the recorded coverage. */
  series: Vec3Series
  coverage: { firstClockS: number; lastClockS: number; samples: number; maxGapS: number }
  warnings: QcMessage[]
}
