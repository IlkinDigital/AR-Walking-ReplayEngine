import { useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { CapsuleGeometry, EdgesGeometry, Group, Mesh, MeshStandardMaterial } from 'three'
import { useScene } from './SceneContext'
import { setSegment, useFatLine } from './fatLine'
import { useStudio } from '../../state/store'
import { quatToScene, toScene, toSceneX, toSceneY, toSceneZ, TRACK } from '../../geometry/coordinates'

/** Thin connector from the headset's floor point to the nearest reference point. */
export function DeviationConnector() {
  const { frame, palette, groundY } = useScene()
  const init = useMemo(() => new Float32Array([0, 0, 0, 1, 0, 0]), [])
  const line = useFatLine(init, { color: palette.deviation, width: 2, dashed: false })
  const nearDot = useRef<Mesh>(null)

  useFrame(() => {
    if (!line || !nearDot.current) return
    const ok = Number.isFinite(frame.dev)
    line.visible = ok
    nearDot.current.visible = ok
    if (!ok) return
    line.frustumCulled = false
    const y = groundY + 0.012
    setSegment(line, frame.sx, y, frame.sz, toSceneX(frame.nearX), y, toSceneZ(frame.nearZ))
    nearDot.current.position.set(toSceneX(frame.nearX), y, toSceneZ(frame.nearZ))
  })
  if (!line) return null
  return (
    <group>
      <primitive object={line} />
      <mesh ref={nearDot} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[0.06, 24]} />
        <meshBasicMaterial color={palette.deviation} />
      </mesh>
    </group>
  )
}

const CAPSULE_RADIUS = 0.17
const CAPSULE_LENGTH = 0.5

/**
 * Recorded capsule (solid) or the illustrative constant-speed simulation
 * (wireframe + persistent SIMULATED tag). Never both styles at once.
 */
export function CapsuleMarker() {
  const { frame, palette, model, groundY } = useScene()
  const mode = useStudio((s) => s.capsuleMode)
  const group = useRef<Group>(null)
  const body = useRef<Group>(null)
  const floorRef = useRef<Mesh>(null)
  const geometry = useMemo(() => new CapsuleGeometry(CAPSULE_RADIUS, CAPSULE_LENGTH, 6, 20), [])
  const solid = useMemo(() => new MeshStandardMaterial({ color: palette.target, roughness: 0.35, metalness: 0.05, transparent: true, opacity: 1 }), [palette.target])
  useEffect(() => () => solid.dispose(), [solid])
  const v1 = model.v1 !== null
  const edges = useMemo(() => new EdgesGeometry(geometry, 25), [geometry])
  useEffect(() => () => { geometry.dispose(); edges.dispose() }, [geometry, edges])

  const recorded = mode === 'recorded' && model.target !== null
  const simulated = mode === 'simulated' && model.simulated !== null

  useFrame(() => {
    if (!group.current) return
    const p = recorded ? frame.target : simulated ? frame.sim : null
    const ok = p !== null && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2])
    group.current.visible = ok
    if (!ok || !p) return
    // Simulated height is unknown: rest the drawing on the track plane.
    const y = recorded ? p[1] : groundY + CAPSULE_RADIUS + CAPSULE_LENGTH / 2
    group.current.position.set(toSceneX(p[0]), toSceneY(y), toSceneZ(p[2]))
    // Footprint ring on the displayed ground plane.
    if (floorRef.current) floorRef.current.position.set(0, groundY - y + 0.005, 0)
    if (body.current) {
      // v1: the recorded capsule rotation, through the same conversion as every pose.
      if (v1 && Number.isFinite(frame.capQuat[0])) {
        const [x, yy, z, w] = quatToScene(frame.capQuat[0], frame.capQuat[1], frame.capQuat[2], frame.capQuat[3])
        body.current.quaternion.set(x, yy, z, w)
      } else body.current.quaternion.identity()
    }
    // Recorded CAPSULE_MATERIAL_VISIBILITY = hidden: drawn as a ghost, not removed.
    solid.opacity = frame.capsuleHidden ? 0.18 : 1
    solid.depthWrite = !frame.capsuleHidden
  })

  if (!recorded && !simulated) return null
  return (
    <group ref={group}>
      {recorded ? (
        <group ref={body}>
          <mesh geometry={geometry} material={solid} />
          {v1 && (
            // Heading notch on the capsule's local forward (+Z in Unity, −Z in the scene).
            <mesh position={[0, 0.18, -CAPSULE_RADIUS - 0.02]} rotation={[-Math.PI / 2, 0, 0]}>
              <coneGeometry args={[0.06, 0.14, 12]} />
              <meshBasicMaterial color={palette.headsetCore} />
            </mesh>
          )}
        </group>
      ) : (
        <>
          <lineSegments geometry={edges}>
            <lineBasicMaterial color={palette.illustrative} transparent opacity={0.85} />
          </lineSegments>
          <mesh geometry={geometry}>
            <meshBasicMaterial color={palette.illustrative} transparent opacity={0.06} depthWrite={false} />
          </mesh>
        </>
      )}
      <mesh ref={floorRef} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.2, 0.235, 40]} />
        <meshBasicMaterial color={recorded ? palette.target : palette.illustrative} transparent opacity={recorded ? 0.8 : 0.45} depthWrite={false} />
      </mesh>
    </group>
  )
}

/** Where the chart hover is pointing: a hollow marker that never moves the clock. */
export function HoverGhost() {
  const { frame, palette } = useScene()
  const g = useRef<Group>(null)
  useFrame(() => {
    if (!g.current) return
    const h = frame.hover
    g.current.visible = h !== null
    if (h) g.current.position.set(h[0], h[1], h[2])
  })
  return (
    <group ref={g} visible={false}>
      <mesh>
        <sphereGeometry args={[0.09, 20, 14]} />
        <meshBasicMaterial color={palette.headsetCore} wireframe transparent opacity={0.7} />
      </mesh>
    </group>
  )
}

/** Where the headset was at the first sample of this lap (recorded). */
export function LapStartMarker() {
  const { model, palette, groundY } = useScene()
  return (
    <group position={toScene(model.view.x[0]!, groundY, model.view.z[0]!)}>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.005, 0]}>
        <ringGeometry args={[0.24, 0.28, 4, 1, Math.PI / 4]} />
        <meshBasicMaterial color={palette.headset} transparent opacity={0.6} depthWrite={false} />
      </mesh>
    </group>
  )
}

/**
 * The capsule's KNOWN start position (TRACK.capsuleStart), always on the
 * Corner0 → Corner3 edge. This is configuration, not a recorded capsule pose.
 */
export function CapsuleStartMarker() {
  const { palette, model, groundY, rawHeights } = useScene()
  const start = capsuleStartOf(model.track)
  if (!start) return null
  // Raw view: the recorded start height (capsule_start_corner0_y). Clean view: on the floor.
  return (
    <group position={toScene(start[0], rawHeights && Number.isFinite(start[1]) ? start[1] : groundY, start[2])}>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.006, 0]}>
        <ringGeometry args={[0.16, 0.2, 36]} />
        <meshBasicMaterial color={palette.target} transparent opacity={0.85} depthWrite={false} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.007, 0]}>
        <circleGeometry args={[0.05, 20]} />
        <meshBasicMaterial color={palette.target} />
      </mesh>
    </group>
  )
}

/**
 * Capsule start: recorded (v1 corners.csv) when the track is recorded; the
 * configured LabChase value only for the configured / custom legacy tracks.
 */
export function capsuleStartOf(track: { source: string; capsuleStart?: [number, number, number] | null } | null): [number, number, number] | null {
  if (!track) return null
  if (track.source === 'recorded') return track.capsuleStart ?? null
  return [TRACK.capsuleStart.x, TRACK.capsuleStart.y, TRACK.capsuleStart.z]
}
