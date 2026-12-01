import { createContext, useContext } from 'react'
import type { DeviationTarget, FrameState } from './frame'
import type { LapModel } from '../../state/lapModel'
import type { ScenePalette } from '../../lib/theme'
import type { OverlayConfig, TrackConfig } from '../../data/types'

export interface SceneCtx {
  model: LapModel
  frame: FrameState
  palette: ScenePalette
  track: TrackConfig | null
  reducedMotion: boolean
  /** Session overlay configurations, indexed by frame.config. */
  configs: OverlayConfig[]
  /** What the deviation indicator measures against (route or reconstructed centerline). */
  deviation: DeviationTarget
  /**
   * Data-frame Y (Corner0 metres) at which ground-plane drawings sit: the
   * estimated floor in the clean floor view, the Corner0 plane (0) in the raw
   * view. Display only; recorded coordinates are never changed.
   */
  groundY: number
  /** Raw view: draw track corners, colliders and capsule start at their recorded heights. */
  rawHeights: boolean
}

export const SceneContext = createContext<SceneCtx | null>(null)

export function useScene(): SceneCtx {
  const v = useContext(SceneContext)
  if (!v) throw new Error('useScene outside SceneRoot')
  return v
}

/** Registered by the canvas so the export menu can capture a PNG of the view. */
export const captureRef: { current: null | (() => string) } = { current: null }
