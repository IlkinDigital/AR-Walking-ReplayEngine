import { create } from 'zustand'
import { splitLaps } from '../data/laps'
import { parseQuestCsv } from '../data/questParser'
import { alignTargetCsv, targetFromSession } from '../data/targets'
import type { AlignedTarget, Lap, QcMessage, Session, TrackConfig } from '../data/types'
import { generateSyntheticSession } from '../demo/synthetic'
import { CANONICAL_TRACK, cornersToText, isCanonicalCorners, parseCornersText, trackFromJson, TrackError } from '../geometry/track'
import { NO_ALIGNMENT, type Alignment } from '../geometry/coordinates'
import type { ThemeName } from '../lib/theme'
import type { V1Session } from '../data/v1/session'
import { expandInputs, planImport, sessionFromPlan, type InputFile } from '../data/import/detect'
import { logImportFailure, logImportSuccess } from '../data/import/diagnostics'
import { v1LapToLap } from './lapModelV1'
import { generateSyntheticV1 } from '../demo/syntheticV1'

export type CapsuleMode = 'off' | 'recorded' | 'simulated'
export type PathColor = 'uniform' | 'deviation'
export type Facing = 'neutral' | 'travel' | 'recorded'
export type CameraPreset = 'iso' | 'top' | 'follow' | 'free'
/** The view a recording opens in, and what Reset (R) returns to. */
export const DEFAULT_CAMERA: CameraPreset = 'follow'

/**
 * Workbench layout. Sizes are px; null means the built-in default
 * (Details 340/380 px wide, bottom dock sized to its content).
 */
export interface PanelLayout {
  sideW: number | null
  dockH: number | null
  timelineOpen: boolean
}
export type LaneKey =
  | 'deviation'
  | 'speed'
  | 'accel'
  | 'distance'
  | 'legacy'
  | 'height'
  | 'angles'
  | 'overlayState'
  | 'capsuleSpeed'
  | 'targetYaw'
  | 'targetPitch'
  | 'routeDev'
  | 'centerlineDev'
  | 'headOrientation'
  | 'angularSpeed'

export const LANE_LABELS: Record<LaneKey, string> = {
  deviation: 'Path deviation',
  speed: 'Speed',
  accel: 'Acceleration',
  distance: 'Distance to capsule',
  legacy: 'Legacy Deviation',
  height: 'Head height',
  angles: 'CSV angles',
  overlayState: 'Overlay state',
  capsuleSpeed: 'Capsule speed',
  targetYaw: 'Target yaw',
  targetPitch: 'Target pitch',
  routeDev: 'Route distance',
  centerlineDev: 'Centerline deviation',
  headOrientation: 'Head orientation',
  angularSpeed: 'Head turn rate',
}

/** Lanes offered for each recording format, in display order. */
export const LANES_BY_FORMAT: Record<'legacy' | 'v1', LaneKey[]> = {
  legacy: ['deviation', 'speed', 'accel', 'distance', 'legacy', 'height', 'angles'],
  v1: ['overlayState', 'speed', 'capsuleSpeed', 'distance', 'targetYaw', 'targetPitch', 'routeDev', 'centerlineDev', 'headOrientation', 'angularSpeed', 'accel', 'height'],
}

/** Independently toggled scene layers. */
export interface Layers {
  route: boolean
  centerline: boolean
  colliderBoxes: boolean
  capsulePath: boolean
  headRay: boolean
  targetFace: boolean
  gait: boolean
  /** Corner name labels in the viewport (off by default). */
  cornerLabels: boolean
}

export type DeviationRef = 'route' | 'centerline'

interface StudioState {
  /** Legacy single-CSV recording. */
  session: Session | null
  /** labchase_replay_v1 four-file session. Exactly one of session / v1 is set. */
  v1: V1Session | null
  importing: boolean
  /** Non-fatal notes from the last import (ignored files, archives read). */
  importNotes: string[]
  layers: Layers
  deviationRef: DeviationRef
  /** Draw the nominal LabChase layout when a v1 session has no recorded corners. */
  nominalTrack: boolean
  laps: Lap[]
  lapWarnings: QcMessage[]
  lapIndex: number
  loadError: string | null
  inlineTarget: AlignedTarget | null
  /** Reference route: the canonical LabChase track unless a per-session override is applied. */
  track: TrackConfig
  trackText: string
  trackError: string | null
  targetFile: AlignedTarget | null
  targetError: string | null
  capsuleMode: CapsuleMode
  pathColor: PathColor
  facing: Facing
  showBody: boolean
  /**
   * Scene heights. 'floor': ground-plane drawings (track, centerline, grid,
   * markers) sit on the estimated floor under the avatar's feet. 'raw': they
   * are drawn at their recorded heights on the Corner0 plane. Display only.
   */
  heightView: HeightView
  signedDeviation: boolean
  lanes: Record<LaneKey, boolean>
  chartsOpen: boolean
  layout: PanelLayout
  theme: ThemeName
  camera: { preset: CameraPreset; nonce: number; fit: number }
  helpOpen: boolean
  /** Diagnostic display alignment; disabled by default and reset per recording. */
  alignment: Alignment

  loadQuest(text: string, fileName: string, byteSize: number, synthetic?: boolean): boolean
  /** Any set of files: v1 session (folder, four CSVs, ZIP, samples only) or a legacy CSV. */
  openFiles(files: InputFile[]): Promise<void>
  loadV1(session: V1Session): void
  loadV1Demo(): void
  setLayer(k: keyof Layers, v: boolean): void
  setDeviationRef(r: DeviationRef): void
  setNominalTrack(v: boolean): void
  loadDemo(): void
  closeSession(): void
  setLap(i: number): void
  setTrackText(text: string): void
  applyTrackText(): void
  loadTrackJson(text: string): void
  resetTrack(): void
  setAlignment(patch: Partial<Alignment>): void
  resetAlignment(): void
  loadTargetCsv(text: string, fileName: string): void
  clearTargetFile(): void
  setCapsuleMode(m: CapsuleMode): void
  setPathColor(m: PathColor): void
  setFacing(f: Facing): void
  setShowBody(v: boolean): void
  setHeightView(v: HeightView): void
  setSignedDeviation(v: boolean): void
  toggleLane(k: LaneKey): void
  setChartsOpen(v: boolean): void
  setLayout(patch: Partial<PanelLayout>): void
  setTheme(t: ThemeName): void
  setCamera(p: CameraPreset): void
  fitView(): void
  setHelpOpen(v: boolean): void
}

export type HeightView = 'floor' | 'raw'

const THEME_KEY = 'labchase.theme'
const HEIGHT_VIEW_KEY = 'labchase.heightView'
const LAYOUT_KEY = 'labchase.layout'
/** Earlier versions remembered a user track here; overrides are now per session only. */
const LEGACY_TRACK_KEY = 'labchase.lastTrack'

const readLocal = (k: string): string | null => {
  try {
    return localStorage.getItem(k)
  } catch {
    return null
  }
}
const writeLocal = (k: string, v: string | null) => {
  try {
    if (v === null) localStorage.removeItem(k)
    else localStorage.setItem(k, v)
  } catch {
    /* storage unavailable: preferences simply don't persist */
  }
}

const DEFAULT_LAYOUT: PanelLayout = { sideW: null, dockH: null, timelineOpen: true }
const size = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null)
const initialLayout = (): PanelLayout => {
  try {
    const raw = JSON.parse(readLocal(LAYOUT_KEY) ?? 'null') as Partial<PanelLayout> | null
    if (!raw || typeof raw !== 'object') return DEFAULT_LAYOUT
    return { sideW: size(raw.sideW), dockH: size(raw.dockH), timelineOpen: raw.timelineOpen !== false }
  } catch {
    return DEFAULT_LAYOUT
  }
}

const initialTheme = (): ThemeName => {
  const saved = readLocal(THEME_KEY)
  if (saved === 'light' || saved === 'dark') return saved
  try {
    return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
  } catch {
    return 'dark'
  }
}

const canonicalText = cornersToText(CANONICAL_TRACK.corners)
writeLocal(LEGACY_TRACK_KEY, null)

const V1_LANES: Partial<Record<LaneKey, boolean>> = { overlayState: true, speed: true, capsuleSpeed: true, distance: true, targetYaw: true, targetPitch: false, routeDev: false, centerlineDev: true, headOrientation: false, angularSpeed: false, accel: false, height: false }
const LEGACY_LANES: Partial<Record<LaneKey, boolean>> = { deviation: true, speed: true, accel: true, distance: false, legacy: false, height: false, angles: false }

export const useStudio = create<StudioState>((set, get) => ({
  session: null,
  v1: null,
  importing: false,
  importNotes: [],
  layers: { route: true, centerline: true, colliderBoxes: false, capsulePath: true, headRay: true, targetFace: false, gait: true, cornerLabels: false },
  deviationRef: 'centerline',
  nominalTrack: false,
  laps: [],
  lapWarnings: [],
  lapIndex: 0,
  loadError: null,
  inlineTarget: null,
  track: CANONICAL_TRACK,
  trackText: canonicalText,
  trackError: null,
  targetFile: null,
  targetError: null,
  capsuleMode: 'off',
  pathColor: 'uniform',
  facing: 'neutral',
  showBody: true,
  heightView: readLocal(HEIGHT_VIEW_KEY) === 'raw' ? 'raw' : 'floor',
  signedDeviation: false,
  lanes: { ...LEGACY_LANES, ...V1_LANES, deviation: true, speed: true } as Record<LaneKey, boolean>,
  chartsOpen: true,
  layout: initialLayout(),
  theme: initialTheme(),
  camera: { preset: DEFAULT_CAMERA, nonce: 0, fit: 0 },
  helpOpen: false,
  alignment: NO_ALIGNMENT,

  loadQuest(text, fileName, byteSize, synthetic = false) {
    try {
      const session = parseQuestCsv(text, { fileName, byteSize, synthetic })
      const { laps, warnings } = splitLaps(session.lapMarker, session.line, session.columns['Start/Stop'] !== undefined)
      const inlineTarget = targetFromSession(session)
      const firstComplete = Math.max(0, laps.findIndex((l) => l.complete))
      set((s) => ({
        session,
        v1: null,
        lanes: { ...s.lanes, ...LEGACY_LANES },
        laps,
        lapWarnings: warnings,
        lapIndex: firstComplete,
        loadError: null,
        inlineTarget,
        targetFile: null,
        targetError: null,
        capsuleMode: inlineTarget ? 'recorded' : 'off',
        facing: session.quaternion ? s.facing : s.facing === 'recorded' ? 'neutral' : s.facing,
        camera: { ...s.camera, preset: DEFAULT_CAMERA, nonce: s.camera.nonce + 1 },
        // Every recording starts on the canonical track with no diagnostic alignment.
        track: CANONICAL_TRACK,
        trackText: canonicalText,
        trackError: null,
        alignment: NO_ALIGNMENT,
      }))
      return true
    } catch (e) {
      set({ loadError: (e as Error).message })
      return false
    }
  },

  async openFiles(files) {
    set({ importing: true })
    // Let "Reading files…" paint before the synchronous parse of a large samples.csv.
    await new Promise((r) => setTimeout(r, 0))
    const started = performance.now()
    let notesSoFar: string[] = []
    try {
      const { files: texts, notes } = await expandInputs(files)
      const plan = planImport(texts, notes)
      notesSoFar = plan.notes ?? []
      if (plan.kind === 'error') {
        console.error(`[ReplayEngine import] failed (${plan.code}): ${plan.message}`, plan.notes)
        set({ loadError: plan.message, importNotes: plan.notes })
        return
      }
      if (plan.kind === 'track-json') {
        get().loadTrackJson(plan.file.text)
        return
      }
      if (plan.kind === 'legacy') {
        if (!get().loadQuest(plan.quest.text, plan.quest.path.split('/').pop() ?? plan.quest.path, plan.quest.size)) return
        if (plan.capsule) get().loadTargetCsv(plan.capsule.text, plan.capsule.path.split('/').pop() ?? plan.capsule.path)
        set({ importNotes: plan.notes })
        return
      }
      const v1 = sessionFromPlan(plan)
      logImportSuccess(v1, performance.now() - started)
      get().loadV1(v1)
      set({ importNotes: plan.notes })
    } catch (e) {
      logImportFailure(e, files)
      set({ loadError: (e as Error).message, importNotes: notesSoFar })
    } finally {
      set({ importing: false })
    }
  },

  loadV1(v1) {
    const laps = v1.laps.map(v1LapToLap)
    // Open the first completed lap, else the first real lap, else the pre-lap segment.
    const completed = v1.laps.findIndex((l) => l.status === 'completed')
    const started = v1.laps.findIndex((l) => l.lapId > 0)
    const lapIndex = completed >= 0 ? completed : Math.max(0, started)
    set((s) => ({
      v1,
      session: null,
      laps,
      lapWarnings: [],
      lapIndex,
      loadError: null,
      inlineTarget: null,
      targetFile: null,
      targetError: null,
      capsuleMode: 'recorded',
      facing: 'recorded',
      lanes: { ...s.lanes, ...V1_LANES },
      deviationRef: v1.has.colliders ? 'centerline' : 'route',
      nominalTrack: false,
      camera: { ...s.camera, preset: DEFAULT_CAMERA, nonce: s.camera.nonce + 1 },
      track: CANONICAL_TRACK,
      trackText: canonicalText,
      trackError: null,
      alignment: NO_ALIGNMENT,
    }))
  },

  loadV1Demo() {
    const g = generateSyntheticV1()
    const enc = new TextEncoder()
    const files: InputFile[] = (
      [
        ['samples.csv', g.samples],
        ['events.csv', g.events],
        ['corners.csv', g.corners],
        ['centerline_colliders.csv', g.colliders],
      ] as const
    ).map(([name, text]) => ({ path: `${g.folder}/${name}`, size: text.length, bytes: enc.encode(text) }))
    void get().openFiles(files)
  },

  setLayer: (k, v) => set((s) => ({ layers: { ...s.layers, [k]: v } })),
  setDeviationRef: (deviationRef) => set({ deviationRef }),
  setNominalTrack: (nominalTrack) => set({ nominalTrack }),

  loadDemo() {
    const demo = generateSyntheticSession()
    if (!get().loadQuest(demo.questCsv, demo.questFileName, demo.questCsv.length, true)) return
    get().loadTargetCsv(demo.targetCsv, demo.targetFileName)
  },

  closeSession() {
    set({ session: null, v1: null, importNotes: [], laps: [], lapWarnings: [], loadError: null, inlineTarget: null, targetFile: null, targetError: null, capsuleMode: 'off' })
  },

  setLap(i) {
    const n = get().laps.length
    if (!n) return
    set({ lapIndex: Math.max(0, Math.min(n - 1, i)) })
  },

  setTrackText(text) {
    set({ trackText: text })
  },

  applyTrackText() {
    try {
      const corners = parseCornersText(get().trackText)
      if (!corners) {
        get().resetTrack()
        return
      }
      const track: TrackConfig = isCanonicalCorners(corners) ? CANONICAL_TRACK : { corners, source: 'custom', note: 'Per-session override' }
      set({ track, trackError: null })
    } catch (e) {
      set({ trackError: e instanceof TrackError ? e.message : String(e) })
    }
  },

  loadTrackJson(text) {
    try {
      const track = trackFromJson(text)
      set({ track: track.source === 'canonical' ? CANONICAL_TRACK : track, trackText: cornersToText(track.corners), trackError: null })
    } catch (e) {
      set({ trackError: (e as Error).message })
    }
  },

  resetTrack() {
    set({ track: CANONICAL_TRACK, trackText: canonicalText, trackError: null })
  },

  setAlignment(patch) {
    set((s) => ({ alignment: { ...s.alignment, ...patch } }))
  },

  resetAlignment() {
    set({ alignment: NO_ALIGNMENT })
  },

  loadTargetCsv(text, fileName) {
    const session = get().session
    if (!session) return
    try {
      const targetFile = alignTargetCsv(text, session, fileName)
      set({ targetFile, targetError: null, capsuleMode: 'recorded' })
    } catch (e) {
      set({ targetError: (e as Error).message })
    }
  },

  clearTargetFile() {
    set((s) => ({ targetFile: null, targetError: null, capsuleMode: s.inlineTarget ? s.capsuleMode : s.capsuleMode === 'recorded' ? 'off' : s.capsuleMode }))
  },

  setCapsuleMode: (capsuleMode) => set({ capsuleMode }),
  setPathColor: (pathColor) => set({ pathColor }),
  setFacing: (facing) => set({ facing }),
  setShowBody: (showBody) => set({ showBody }),
  setHeightView(heightView) {
    writeLocal(HEIGHT_VIEW_KEY, heightView)
    set({ heightView })
  },
  setSignedDeviation: (signedDeviation) => set({ signedDeviation }),
  toggleLane: (k) => set((s) => ({ lanes: { ...s.lanes, [k]: !s.lanes[k] } })),
  setChartsOpen: (chartsOpen) => set({ chartsOpen }),
  setLayout(patch) {
    const layout = { ...get().layout, ...patch }
    writeLocal(LAYOUT_KEY, JSON.stringify(layout))
    set({ layout })
  },
  setTheme(theme) {
    writeLocal(THEME_KEY, theme)
    set({ theme })
  },
  setCamera: (preset) => set((s) => ({ camera: { ...s.camera, preset, nonce: s.camera.nonce + 1 } })),
  fitView: () => set((s) => ({ camera: { ...s.camera, fit: s.camera.fit + 1 } })),
  setHelpOpen: (helpOpen) => set({ helpOpen }),
}))

/** The capsule series the current mode should show (recorded file wins over inline). */
export const selectRecordedTarget = (s: StudioState): AlignedTarget | null => s.targetFile ?? s.inlineTarget
