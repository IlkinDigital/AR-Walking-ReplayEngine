import { useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { BufferGeometry, Float32BufferAttribute, Group, Mesh, Quaternion, Vector3 } from 'three'
import { useScene } from './SceneContext'
import { setSegment, useFatLine } from './fatLine'
import { useStudio } from '../../state/store'
import { quatToScene, toScene, toSceneX, toSceneY, toSceneZ } from '../../geometry/coordinates'
import type { LapModel } from '../../state/lapModel'

/**
 * Segment pairs between consecutive samples that may be joined: both finite
 * and (for v1) no gap and no untracked sample. Lines never bridge a gap.
 * `prefix[i]` = number of segments that end at or before sample i, so a trail
 * up to the playhead is `instanceCount = prefix[i]`.
 */
export function pairSegments(m: LapModel, x: ArrayLike<number>, y: ArrayLike<number> | number, z: ArrayLike<number>, extraOk?: (i: number) => boolean) {
  const n = m.n
  const pos: number[] = []
  const starts: number[] = []
  const prefix = new Int32Array(n)
  let count = 0
  const Y = (i: number) => (typeof y === 'number' ? y : y[i]!)
  for (let i = 0; i + 1 < n; i++) {
    const ok =
      (m.v1 ? m.v1.interpOk[i] === 1 : true) &&
      Number.isFinite(x[i]!) && Number.isFinite(Y(i)) && Number.isFinite(z[i]!) &&
      Number.isFinite(x[i + 1]!) && Number.isFinite(Y(i + 1)) && Number.isFinite(z[i + 1]!) &&
      (!extraOk || extraOk(i))
    if (ok) {
      pos.push(toSceneX(x[i]!), toSceneY(Y(i)), toSceneZ(z[i]!), toSceneX(x[i + 1]!), toSceneY(Y(i + 1)), toSceneZ(z[i + 1]!))
      starts.push(i)
      count++
    }
    prefix[i + 1] = count
  }
  return { positions: pos.length ? new Float32Array(pos) : null, prefix, starts: Int32Array.from(starts) }
}

/** The capsule's complete recorded trajectory (faint) and its traversed part. */
export function CapsuleTrajectory() {
  const { model, frame, palette, groundY } = useScene()
  const show = useStudio((s) => s.layers.capsulePath)
  const cap = model.v1?.capsule ?? null
  const segs = useMemo(() => (cap ? pairSegments(model, cap.x, cap.y, cap.z) : null), [model, cap])
  const floor = useMemo(() => (cap ? pairSegments(model, cap.x, groundY + 0.006, cap.z) : null), [model, cap, groundY])
  const ghost = useFatLine(show ? (segs?.positions ?? null) : null, { color: palette.target, width: 1.2, opacity: 0.35, segments: true })
  const trail = useFatLine(show ? (segs?.positions ?? null) : null, { color: palette.target, width: 2.2, opacity: 0.9, segments: true })
  const shadow = useFatLine(show ? (floor?.positions ?? null) : null, { color: palette.target, width: 1, opacity: 0.16, segments: true })
  useFrame(() => {
    if (trail && segs) trail.geometry.instanceCount = segs.prefix[frame.cursor.i]!
  })
  if (!show || !cap) return null
  return (
    <group>
      {shadow && <primitive object={shadow} />}
      {ghost && <primitive object={ghost} />}
      {trail && <primitive object={trail} />}
    </group>
  )
}

/**
 * Reconstructed walking centerline (long axis of each enabled BoxCollider) and,
 * optionally, the collider footprints. Disabled colliders are drawn faintly.
 */
export function Centerline() {
  const { model, palette, groundY, rawHeights } = useScene()
  const showLine = useStudio((s) => s.layers.centerline)
  const showBoxes = useStudio((s) => s.layers.colliderBoxes)
  const set = model.v1?.colliders ?? null
  // Raw view: the collider's recorded centre height. Clean view: on the floor.
  const yOf = (b: { a: number[] }, lift: number) => (rawHeights && Number.isFinite(b.a[1]!) ? b.a[1]! : groundY) + lift
  const lines = useMemo(() => {
    if (!set) return null
    const p: number[] = []
    for (const b of set.boxes) if (b.enabled !== 0) p.push(...toScene(b.a[0], yOf(b, 0.012), b.a[2]), ...toScene(b.b[0], yOf(b, 0.012), b.b[2]))
    return p.length ? new Float32Array(p) : null
  }, [set, groundY, rawHeights])
  const outlines = useMemo(() => {
    if (!set) return { on: null, off: null }
    const on: number[] = [], off: number[] = []
    for (const b of set.boxes) {
      const arr = b.enabled === 0 ? off : on
      for (let k = 0; k < 4; k++) {
        const a = b.footprint[k]!, c = b.footprint[(k + 1) % 4]!
        arr.push(...toScene(a[0], yOf(b, 0.01), a[1]), ...toScene(c[0], yOf(b, 0.01), c[1]))
      }
    }
    return { on: on.length ? new Float32Array(on) : null, off: off.length ? new Float32Array(off) : null }
  }, [set, groundY, rawHeights])
  const fill = useMemo(() => {
    if (!set) return null
    const g = new BufferGeometry()
    const v: number[] = []
    for (const b of set.boxes) {
      if (b.enabled === 0) continue
      const f = b.footprint.map(([x, z]) => toScene(x, yOf(b, 0.004), z))
      v.push(...f[0]!, ...f[1]!, ...f[2]!, ...f[0]!, ...f[2]!, ...f[3]!)
    }
    g.setAttribute('position', new Float32BufferAttribute(v, 3))
    return g
  }, [set, groundY, rawHeights])
  useEffect(() => () => fill?.dispose(), [fill])
  const center = useFatLine(showLine ? lines : null, { color: palette.centerline, width: 2.2, dashed: true, dashSize: 0.5, gapSize: 0.3, segments: true })
  const boxOn = useFatLine(showBoxes ? outlines.on : null, { color: palette.centerline, width: 1, opacity: 0.7, segments: true })
  const boxOff = useFatLine(showBoxes ? outlines.off : null, { color: palette.centerline, width: 1, opacity: 0.25, dashed: true, dashSize: 0.2, gapSize: 0.2, segments: true })
  if (!set) return null
  return (
    <group>
      {showBoxes && fill && (
        <mesh geometry={fill}>
          <meshBasicMaterial color={palette.centerline} transparent opacity={0.07} side={2} depthWrite={false} />
        </mesh>
      )}
      {boxOn && <primitive object={boxOn} />}
      {boxOff && <primitive object={boxOff} />}
      {center && <primitive object={center} />}
    </group>
  )
}

/** Ring on the corner the capsule is heading to (recorded capsule_waypoint_index). */
export function WaypointHighlight() {
  const { model, frame, palette, groundY, rawHeights } = useScene()
  const g = useRef<Group>(null)
  const track = model.track
  const show = useStudio((s) => s.layers.route)
  useFrame(({ clock }) => {
    const grp = g.current
    if (!grp) return
    const wp = frame.waypoint
    let p: [number, number, number] | null = null
    if (track && Number.isInteger(wp) && wp >= 0 && wp < track.corners.length) p = toScene(track.corners[wp]![0], (rawHeights ? (track.cornerY?.[wp] ?? 0) : groundY) + 0.02, track.corners[wp]![1])
    else if (wp === -1 && track?.capsuleStart) p = toScene(track.capsuleStart[0], (rawHeights && Number.isFinite(track.capsuleStart[1]) ? track.capsuleStart[1] : groundY) + 0.02, track.capsuleStart[2])
    grp.visible = show && p !== null
    if (p) {
      grp.position.set(p[0], p[1], p[2])
      grp.scale.setScalar(1 + 0.08 * Math.sin(clock.elapsedTime * 3))
    }
  })
  if (!model.v1) return null
  return (
    <group ref={g} visible={false}>
      <mesh rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.42, 0.5, 48]} />
        <meshBasicMaterial color={palette.target} transparent opacity={0.85} depthWrite={false} />
      </mesh>
    </group>
  )
}

const FWD = new Vector3()
const Q = new Quaternion()
const RAY_LEN = 2.2

/** Head-forward ray from the recorded quaternion. It is NOT eye gaze. */
export function HeadRay() {
  const { model, frame, palette } = useScene()
  const show = useStudio((s) => s.layers.headRay)
  const init = useMemo(() => new Float32Array([0, 0, 0, 0, 0, -1]), [])
  const line = useFatLine(init, { color: palette.headsetCore, width: 1.6, opacity: 0.85, dashed: false })
  const tip = useRef<Mesh>(null)
  useFrame(() => {
    if (!line || !tip.current) return
    const ok = show && model.quaternion !== null && Number.isFinite(frame.quat[0]) && Number.isFinite(frame.sx)
    line.visible = ok
    tip.current.visible = ok
    if (!ok) return
    const [x, y, z, w] = quatToScene(frame.quat[0], frame.quat[1], frame.quat[2], frame.quat[3])
    Q.set(x, y, z, w)
    // Unity forward +Z maps to scene −Z.
    FWD.set(0, 0, -1).applyQuaternion(Q)
    line.frustumCulled = false
    const ex = frame.sx + FWD.x * RAY_LEN, ey = frame.sy + FWD.y * RAY_LEN, ez = frame.sz + FWD.z * RAY_LEN
    setSegment(line, frame.sx + FWD.x * 0.12, frame.sy + FWD.y * 0.12, frame.sz + FWD.z * 0.12, ex, ey, ez)
    tip.current.position.set(ex, ey, ez)
  })
  if (!line || !model.v1) return null
  return (
    <group>
      <primitive object={line} />
      <mesh ref={tip}>
        <sphereGeometry args={[0.035, 12, 8]} />
        <meshBasicMaterial color={palette.headsetCore} />
      </mesh>
    </group>
  )
}

/** Recorded target-face point (the transform Unity aims angles at). */
export function TargetFaceMarker() {
  const { model, frame, palette } = useScene()
  const show = useStudio((s) => s.layers.targetFace)
  const g = useRef<Mesh>(null)
  useFrame(() => {
    if (!g.current) return
    const p = frame.targetFace
    const ok = show && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2])
    g.current.visible = ok
    if (ok) g.current.position.set(toSceneX(p[0]), toSceneY(p[1]), toSceneZ(p[2]))
  })
  if (!model.v1) return null
  return (
    <mesh ref={g} visible={false}>
      <octahedronGeometry args={[0.07, 0]} />
      <meshBasicMaterial color={palette.target} wireframe />
    </mesh>
  )
}

/** Samples recorded while tracking was lost, drawn as red segments under the path. */
export function TrackingLossMarks() {
  const { model, palette, groundY } = useScene()
  const v = model.v1
  const segs = useMemo(() => {
    if (!v || !v.trackingLoss.length) return null
    const p: number[] = []
    for (let i = 0; i < model.n; i++) {
      if (v.tracking[i] !== 1 || !Number.isFinite(model.x[i]!)) continue
      p.push(...toScene(model.x[i]!, model.y[i]!, model.z[i]!), ...toScene(model.x[i]!, groundY + 0.01, model.z[i]!))
    }
    return p.length ? new Float32Array(p) : null
  }, [model, v, groundY])
  const line = useFatLine(segs, { color: palette.danger, width: 1.5, opacity: 0.8, segments: true })
  return line ? <primitive object={line} /> : null
}
