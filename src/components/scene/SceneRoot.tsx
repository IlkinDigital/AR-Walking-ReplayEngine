import { useEffect, useMemo, useState } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { NoToneMapping } from 'three'
import { SceneContext, captureRef, useScene, type SceneCtx } from './SceneContext'
import { computeFrame, createFrameState, type DeviationTarget } from './frame'
import { CapsuleTrajectory, Centerline, HeadRay, TargetFaceMarker, TrackingLossMarks, WaypointHighlight } from './V1Layers'
import { toDisplayConfig } from '../../state/lapModelV1'
import { capsuleStartOf } from './Markers'
import { HeadsetPath } from './HeadsetPath'
import { Avatar } from './Avatar'
import { Floor, TrackReference } from './Reference'
import { CapsuleMarker, CapsuleStartMarker, DeviationConnector, HoverGhost, LapStartMarker } from './Markers'
import { CameraRig } from './CameraRig'
import { OverlayScreen } from './OverlayScreen'
import type { OverlayConfig } from '../../data/types'

const NO_CONFIGS: OverlayConfig[] = []
import { useLap } from '../../state/lapContext'
import { useStudio } from '../../state/store'
import { PALETTES } from '../../lib/theme'
import { hover, playback } from '../../playback/controller'
import { LabelLayer, LabelProjector, type LabelRegistry, type LabelSpec } from './labels'
import { fmtNum } from '../../lib/format'
import type { FrameState } from './frame'
import { toScene, TRACK } from '../../geometry/coordinates'

/**
 * Advances the shared clock at the start of each rendered frame and computes
 * the per-frame state every other scene component reads. Demand rendering:
 * frames are requested only while playing, on seeks, hover, and camera motion.
 */
function ClockDriver() {
  const { model, frame, track, deviation } = useScene()
  const invalidate = useThree((s) => s.invalidate)
  useEffect(() => {
    playback.setDriver({ requestFrame: () => invalidate() })
    const offTime = playback.subscribeTime(() => invalidate())
    const offHover = hover.subscribe(() => invalidate())
    return () => {
      playback.setDriver(null)
      offTime()
      offHover()
    }
  }, [invalidate])
  useEffect(() => invalidate(), [model, track, deviation, invalidate])
  useFrame(() => {
    if (playback.playing) {
      playback.advance(performance.now())
      invalidate()
    }
    computeFrame(model, deviation, playback.time, hover.value, frame)
  }, -20)
  return null
}

function CaptureBridge() {
  const gl = useThree((s) => s.gl)
  const scene = useThree((s) => s.scene)
  const camera = useThree((s) => s.camera)
  useEffect(() => {
    captureRef.current = () => {
      gl.render(scene, camera)
      return gl.domElement.toDataURL('image/png')
    }
    return () => {
      captureRef.current = null
    }
  }, [gl, scene, camera])
  return null
}

function usePrefersReducedMotion() {
  const [v, setV] = useState(() => (typeof window !== 'undefined' ? window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false : false))
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!mq) return
    const on = () => setV(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  return v
}

export default function SceneRoot() {
  const { model } = useLap()
  const theme = useStudio((s) => s.theme)
  const track = model.track
  const palette = PALETTES[theme]
  const reducedMotion = usePrefersReducedMotion()
  const [frame] = useState(createFrameState)
  const legacyConfigs = useStudio((s) => s.session?.overlay.configs ?? NO_CONFIGS)
  const v1Configs = model.v1?.configs
  const configs = useMemo(() => (v1Configs ? v1Configs.map(toDisplayConfig) : legacyConfigs), [v1Configs, legacyConfigs])
  const deviationRef = useStudio((s) => s.deviationRef)
  const deviation = useMemo<DeviationTarget>(() => {
    if (model.v1 && deviationRef === 'centerline' && model.v1.centerline) return { kind: 'segments', segs: model.v1.centerline.segs }
    return track ? { kind: 'quad', corners: track.corners } : null
  }, [model, deviationRef, track])
  const heightView = useStudio((s) => s.heightView)
  const rawHeights = heightView === 'raw'
  const groundY = rawHeights ? 0 : model.floorY
  const ctx = useMemo<SceneCtx>(() => ({ model, frame, palette, track, reducedMotion, configs, deviation, groundY, rawHeights }), [model, frame, palette, track, reducedMotion, configs, deviation, groundY, rawHeights])
  const showHeadRay = useStudio((s) => s.layers.headRay)
  const showCornerLabels = useStudio((s) => s.layers.cornerLabels)
  const [registry] = useState<LabelRegistry>(() => new Map())
  const labels = useMemo(() => buildLabels(model, track, deviation, showHeadRay, showCornerLabels, groundY, rawHeights), [model, track, deviation, showHeadRay, showCornerLabels, groundY, rawHeights])

  return (
    <div className="absolute inset-0">
    <Canvas
      frameloop="demand"
      dpr={[1, 2]}
      gl={{ antialias: true, powerPreference: 'high-performance' }}
      camera={{ fov: 36, near: 0.05, far: 600, position: [18, 16, 22] }}
      onCreated={({ gl }) => {
        gl.toneMapping = NoToneMapping
      }}
      aria-label="3D replay of the recorded headset path"
    >
      <SceneContext.Provider value={ctx}>
        <color attach="background" args={[palette.stage]} />
        <fog attach="fog" args={[palette.stage, 70, 220]} />
        <hemisphereLight args={[palette.hemiSky, palette.hemiGround, 1.35]} />
        <directionalLight position={[6, 12, 8]} intensity={1.5} />
        <directionalLight position={[-8, 6, -10]} intensity={0.35} />
        <ClockDriver />
        <Floor />
        <TrackReference />
        <LapStartMarker />
        <CapsuleStartMarker />
        <Centerline />
        <WaypointHighlight />
        <CapsuleTrajectory />
        <HeadsetPath />
        <TrackingLossMarks />
        <DeviationConnector />
        <CapsuleMarker />
        <TargetFaceMarker />
        <Avatar />
        <HeadRay />
        <OverlayScreen />
        <HoverGhost />
        <CameraRig />
        <CaptureBridge />
        <LabelProjector specs={labels} registry={registry} frame={frame} />
      </SceneContext.Provider>
    </Canvas>
    <LabelLayer specs={labels} registry={registry} />
    </div>
  )
}

function buildLabels(model: ReturnType<typeof useLap>['model'], track: SceneCtx['track'], deviation: DeviationTarget, headRay: boolean, cornerLabels: boolean, g: number, raw: boolean): LabelSpec[] {
  const start = capsuleStartOf(track)
  const out: LabelSpec[] = [
    { key: 'ax', className: 'scene-label scene-label--axis', content: '+X', pos: () => toScene(2.45, g + 0.02, 0) },
    { key: 'az', className: 'scene-label scene-label--axis', content: '+Z', pos: () => toScene(0, g + 0.02, 2.45) },
    { key: 'start', className: 'scene-label scene-label--muted', content: model.view.aligned ? 'Lap start (aligned)' : 'Lap start', pos: () => (Number.isFinite(model.view.x[0]!) ? toScene(model.view.x[0]!, g + 0.05, model.view.z[0]! + 1.1) : null) },
  ]
  if (start) {
    out.push({
      key: 'capstart',
      className: 'scene-label scene-label--target',
      content: track?.source === 'recorded' ? 'Capsule start · recorded' : `Capsule start · ${TRACK.capsuleStart.x} m`,
      pos: () => toScene(start[0], (raw && Number.isFinite(start[1]) ? start[1] : g) + 0.05, start[2] - 0.9),
    })
  }
  if (model.v1 && headRay && model.quaternion) {
    out.push({
      key: 'ray',
      className: 'scene-label scene-label--dim',
      content: 'head-forward (not eye gaze)',
      pos: (f: FrameState) => {
        if (!Number.isFinite(f.quat[0])) return null
        return [f.sx, f.sy + 0.32, f.sz]
      },
    })
  }
  if (model.v1 && model.v1.centerline) {
    const b0 = model.v1.centerline.boxes[0]!
    out.push({ key: 'cl', className: 'scene-label scene-label--dim', content: 'walking centerline (colliders)', pos: () => toScene((b0.a[0] + b0.b[0]) / 2, (raw ? b0.a[1] : g) + 0.02, (b0.a[2] + b0.b[2]) / 2 + 0.9) })
  }
  if (track) {
    const c = track.corners
    // Names only, and only when switched on: corner coordinates are listed in the Details tab.
    if (cornerLabels) c.forEach(([x, z], i) =>
      out.push({
        key: `p${i}`,
        className: 'scene-label',
        content: <span className="scene-label__key">{track.cornerNames?.[i] ?? `Corner${i}`}</span>,
        pos: () => toScene(x, (raw ? (track.cornerY?.[i] ?? 0) : g) + 0.5, z),
      }),
    )
    // Edge lengths in metres, just outside the rectangle.
    const edge = (i: number, j: number, ox: number, oz: number) => {
      const len = Math.hypot(c[j]![0] - c[i]![0], c[j]![1] - c[i]![1])
      out.push({
        key: `e${i}${j}`,
        className: 'scene-label scene-label--dim',
        content: `${Number(len.toFixed(3))} m`,
        pos: () => toScene((c[i]![0] + c[j]![0]) / 2 + ox, g + 0.02, (c[i]![1] + c[j]![1]) / 2 + oz),
      })
    }
    edge(0, 3, 0, -1.6)
    edge(0, 1, -1.8, 0)
    // Track-status warnings (custom, borrowed, nominal) are shown in the Details panel, not in the viewport.
  }
  if (deviation) {
    out.push({
      key: 'dev',
      className: `scene-label scene-label--dev${model.view.aligned ? ' is-demo' : ''}`,
      // Just beyond the nearest reference point, away from the avatar (data frame, then mapped).
      pos: (f: FrameState) => {
        if (!Number.isFinite(f.dev)) return null
        const dx = f.nearX - f.vx, dz = f.nearZ - f.vz
        const len = Math.hypot(dx, dz)
        return len > 0.03 ? toScene(f.nearX + (dx / len) * 0.6, g + 0.02, f.nearZ + (dz / len) * 0.6) : toScene(f.vx + 0.6, g + 0.02, f.vz)
      },
      text: (f: FrameState) => `${fmtNum(f.dev, 2)} m${f.aligned ? ' aligned' : deviation.kind === 'segments' ? ' to centerline' : model.v1 ? ' to route' : ''}`,
    })
  }
  // No caption on the in-scene overlay marker: the HUD beside the viewport
  // already shows the overlay configuration and state.
  return out
}
