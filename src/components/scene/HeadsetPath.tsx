import { useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { Color } from 'three'
import type { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import { useScene } from './SceneContext'
import { setSegment, useFatLine } from './fatLine'
import { useStudio } from '../../state/store'
import { seriesToScene, toSceneX, toSceneY, toSceneZ } from '../../geometry/coordinates'
import { pairSegments } from './V1Layers'

/** Deviation colour scale end, shared with the legend. */
export function deviationScale(p95: number | undefined): number {
  return Math.max(0.25, Number.isFinite(p95) ? (p95 as number) * 1.15 : 0.5)
}

export function deviationColor(d: number, scale: number, low: Color, mid: Color, high: Color, out: Color): Color {
  const u = Math.max(0, Math.min(1, d / scale))
  if (u < 0.5) return out.copy(low).lerp(mid, u * 2)
  return out.copy(mid).lerp(high, (u - 0.5) * 2)
}

/**
 * Recorded headset trajectory: full-lap ghost, overlay-active underlay, a
 * traversed trail clipped deterministically to the playhead, and a floor
 * projection for depth. No state is accumulated, so scrubbing back is exact.
 */
export function HeadsetPath() {
  const { model } = useScene()
  return model.v1 ? <HeadsetPathV1 /> : <HeadsetPathLegacy />
}

function HeadsetPathLegacy() {
  const { model, frame, palette } = useScene()
  const pathColor = useStudio((s) => s.pathColor)
  // Colour follows what is drawn: aligned deviation when the diagnostic is on.
  const shownRef = model.alignedReference ?? model.reference
  const shownStats = model.alignedStats ?? model.refStats
  const byDeviation = pathColor === 'deviation' && shownRef !== null

  // Displayed path (raw unless a diagnostic alignment is enabled), at recorded height.
  const positions = useMemo(() => seriesToScene(model.view.x, model.y, model.view.z), [model])
  const floor = useMemo(() => seriesToScene(model.view.x, 0.004, model.view.z), [model])
  // With an alignment on, the untouched recording stays visible as a reference.
  const rawPositions = useMemo(() => (model.view.aligned ? seriesToScene(model.x, model.y, model.z) : null), [model])

  const colors = useMemo(() => {
    if (!byDeviation || !shownRef) return null
    const low = new Color(palette.devLow), mid = new Color(palette.devMid), high = new Color(palette.devHigh), c = new Color()
    const scale = deviationScale(shownStats?.p95)
    const out = new Float32Array(model.n * 3)
    for (let i = 0; i < model.n; i++) {
      deviationColor(shownRef.dist[i]!, scale, low, mid, high, c)
      out[i * 3] = c.r
      out[i * 3 + 1] = c.g
      out[i * 3 + 2] = c.b
    }
    return out
  }, [byDeviation, shownRef, shownStats, model.n, palette])

  // Segments recorded while the overlay manager was on (both ends ON, as legacy).
  const overlaySegments = useMemo(() => {
    const segs: number[] = []
    for (let i = 1; i < model.n; i++) {
      if (model.state[i - 1] === 1 && model.state[i] === 1) {
        segs.push(positions[(i - 1) * 3]!, positions[(i - 1) * 3 + 1]!, positions[(i - 1) * 3 + 2]!, positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!)
      }
    }
    return segs.length ? new Float32Array(segs) : null
  }, [model, positions])

  const tipInit = useMemo(() => new Float32Array(6), [])
  const rawLine = useFatLine(rawPositions, { color: palette.illustrative, width: 1.2, opacity: 0.55, dashed: true, dashSize: 0.25, gapSize: 0.2 })
  const ghost = useFatLine(positions, { color: palette.headset, width: 1.5, opacity: 0.45, colors })
  const floorLine = useFatLine(floor, { color: palette.headset, width: 1, opacity: 0.14 })
  const overlayLine = useFatLine(overlaySegments, { color: palette.overlay, width: 6, opacity: 0.2, segments: true, renderOrder: -1 })
  const trail = useFatLine(positions, { color: palette.headset, width: 3.2, colors })
  const tip = useFatLine(tipInit, { color: palette.headset, width: 3.2 })
  const tipColor = useRef(new Color())
  const low = useMemo(() => [new Color(palette.devLow), new Color(palette.devMid), new Color(palette.devHigh)] as const, [palette])

  useFrame(() => {
    const i = frame.cursor.i
    if (trail) trail.geometry.instanceCount = i
    if (tip) {
      tip.frustumCulled = false
      setSegment(tip, positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!, frame.sx, frame.sy, frame.sz)
      const mat = tip.material as LineMaterial
      if (colors && shownRef) {
        deviationColor(shownRef.dist[i]!, deviationScale(shownStats?.p95), low[0], low[1], low[2], tipColor.current)
        mat.color.copy(tipColor.current)
      } else mat.color.set(palette.headset)
    }
  })

  return (
    <group>
      {rawLine && <primitive object={rawLine} />}
      {floorLine && <primitive object={floorLine} />}
      {overlayLine && <primitive object={overlayLine} />}
      {ghost && <primitive object={ghost} />}
      {trail && <primitive object={trail} />}
      {tip && <primitive object={tip} />}
    </group>
  )
}

/**
 * v1 headset trajectory as independent segments, so it never bridges a sample
 * gap or an untracked stretch. Colour by deviation follows the selected
 * reference (route or reconstructed centerline).
 */
function HeadsetPathV1() {
  const { model, frame, palette } = useScene()
  const pathColor = useStudio((s) => s.pathColor)
  const deviationRef = useStudio((s) => s.deviationRef)
  const v = model.v1!
  const dev = deviationRef === 'centerline' && v.centerlineDev ? v.centerlineDev : (model.reference?.dist ?? null)
  const byDeviation = pathColor === 'deviation' && dev !== null

  const seg = useMemo(() => pairSegments(model, model.x, model.y, model.z), [model])
  const floorSeg = useMemo(() => pairSegments(model, model.x, 0.004, model.z), [model])
  const overlaySeg = useMemo(() => pairSegments(model, model.x, model.y, model.z, (i) => model.state[i] === 1 && model.state[i + 1] === 1), [model])
  const scale = useMemo(() => {
    if (!dev) return 0.5
    const vals = Array.from(dev).filter(Number.isFinite).sort((a, b) => a - b)
    return deviationScale(vals.length ? vals[Math.floor(vals.length * 0.95)] : undefined)
  }, [dev])
  const colors = useMemo(() => {
    if (!byDeviation || !dev || !seg.positions) return null
    const low = new Color(palette.devLow), mid = new Color(palette.devMid), high = new Color(palette.devHigh), c = new Color()
    const out = new Float32Array(seg.starts.length * 6)
    seg.starts.forEach((i, k) => {
      for (let e = 0; e < 2; e++) {
        deviationColor(dev[i + e]!, scale, low, mid, high, c)
        out.set([c.r, c.g, c.b], k * 6 + e * 3)
      }
    })
    return out
  }, [byDeviation, dev, seg, scale, palette])

  const tipInit = useMemo(() => new Float32Array(6), [])
  const ghost = useFatLine(seg.positions, { color: palette.headset, width: 1.5, opacity: 0.45, colors, segments: true })
  const floorLine = useFatLine(floorSeg.positions, { color: palette.headset, width: 1, opacity: 0.14, segments: true })
  const overlayLine = useFatLine(overlaySeg.positions, { color: palette.overlay, width: 6, opacity: 0.2, segments: true, renderOrder: -1 })
  const trail = useFatLine(seg.positions, { color: palette.headset, width: 3.2, colors, segments: true })
  const tip = useFatLine(tipInit, { color: palette.headset, width: 3.2 })

  useFrame(() => {
    const i = frame.cursor.i
    if (trail) trail.geometry.instanceCount = seg.prefix[i]!
    if (tip) {
      tip.frustumCulled = false
      // The partial segment to the playhead exists only where interpolation is allowed.
      tip.visible = !frame.hold && v.interpOk[i] === 1
      setSegment(tip, toSceneX(model.x[i]!), toSceneY(model.y[i]!), toSceneZ(model.z[i]!), frame.sx, frame.sy, frame.sz)
    }
  })

  return (
    <group>
      {floorLine && <primitive object={floorLine} />}
      {overlayLine && <primitive object={overlayLine} />}
      {ghost && <primitive object={ghost} />}
      {trail && <primitive object={trail} />}
      {tip && <primitive object={tip} />}
    </group>
  )
}
