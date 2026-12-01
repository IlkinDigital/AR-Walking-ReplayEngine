import { useEffect, useMemo } from 'react'
import { Grid } from '@react-three/drei'
import { BufferGeometry, Float32BufferAttribute } from 'three'
import { useScene } from './SceneContext'
import { useFatLine } from './fatLine'
import { seriesToScene, toScene } from '../../geometry/coordinates'
import { travelLoop } from '../../geometry/track'
import { TRACK } from '../../geometry/trackConfig'
import { useStudio } from '../../state/store'

const AXIS_LEN = 2

/**
 * Ground grid: 1 m cells, 5 m sections, Corner0 at a grid intersection, plus
 * +X / +Z axis arrows in metres. Drawn on the estimated floor in the clean
 * view and on the Corner0 plane (y = 0) in the raw view.
 */
export function Floor() {
  const { palette, model, groundY } = useScene()
  const b = model.bounds
  const span = Math.max(b.maxX - b.minX, b.maxZ - b.minZ, 4)
  const axisX = useMemo(() => Float32Array.from([...toScene(0, 0.01, 0), ...toScene(AXIS_LEN, 0.01, 0)]), [])
  const axisZ = useMemo(() => Float32Array.from([...toScene(0, 0.01, 0), ...toScene(0, 0.01, AXIS_LEN)]), [])
  const xLine = useFatLine(axisX, { color: palette.axisX, width: 2.5 })
  const zLine = useFatLine(axisZ, { color: palette.axisZ, width: 2.5 })
  return (
    <group position={[0, groundY, 0]}>
      <Grid
        position={[0, -0.002, 0]}
        args={[10, 10]}
        infiniteGrid
        cellSize={1}
        cellThickness={0.6}
        cellColor={palette.grid}
        sectionSize={5}
        sectionThickness={1}
        sectionColor={palette.gridSection}
        fadeDistance={span * 3.2 + 30}
        fadeStrength={1.6}
        followCamera={false}
      />
      {xLine && <primitive object={xLine} />}
      {zLine && <primitive object={zLine} />}
    </group>
  )
}

/** The reference rectangle in waypoint order, from the shared track config (or a session override). */
export function TrackReference() {
  const { palette, track, model, groundY, rawHeights } = useScene()
  const showRoute = useStudio((s) => s.layers.route)
  const corners = track && showRoute ? track.corners : null
  // Dashed whenever the outline is not this lap's own recorded or configured track.
  const custom = track?.source === 'custom' || (track?.borrowedFromLap ?? null) !== null || (model.v1 !== null && track?.source === 'canonical')
  // Recorded corner heights in the raw view; all on the floor in the clean view.
  const cornerY = rawHeights ? track?.cornerY : undefined
  const base = rawHeights ? 0 : groundY
  // Arrows only when the direction is known: configured (legacy) or inferred from the recorded capsule path (v1).
  const direction = track?.direction !== undefined ? track.direction : TRACK.direction

  const loop = useMemo(() => {
    if (!corners) return null
    const xs = [0, 1, 2, 3, 0].map((i) => corners[i]![0])
    const ys = [0, 1, 2, 3, 0].map((i) => (cornerY?.[i] ?? base) + 0.008)
    const zs = [0, 1, 2, 3, 0].map((i) => corners[i]![1])
    return seriesToScene(xs, ys, zs)
  }, [corners, cornerY, base])
  const line = useFatLine(loop, { color: palette.reference, width: 2.4, dashed: custom, dashSize: 0.6, gapSize: 0.35 })

  // Flat chevrons at each edge midpoint, pointing in the capsule's travel
  // direction (TRACK.direction: counter-clockwise seen from above).
  const chevrons = useMemo(() => {
    if (!corners || !direction) return null
    const loopC = travelLoop(corners, direction)
    const g = new BufferGeometry()
    const v: number[] = []
    for (let i = 0; i < 4; i++) {
      const a = loopC[i]!, b = loopC[(i + 1) % 4]!
      const ax = a.x, az = a.z, bx = b.x, bz = b.z
      const dx = bx - ax, dz = bz - az
      const len = Math.hypot(dx, dz)
      const ux = dx / len, uz = dz / len
      const mx = (ax + bx) / 2, mz = (az + bz) / 2
      const s = 0.6
      const pts: [number, number][] = [
        [mx + ux * s, mz + uz * s],
        [mx - ux * s * 0.6 - uz * s * 0.7, mz - uz * s * 0.6 + ux * s * 0.7],
        [mx - ux * s * 0.6 + uz * s * 0.7, mz - uz * s * 0.6 - ux * s * 0.7],
      ]
      for (const [x, z] of pts) v.push(...toScene(x, base + 0.01, z))
    }
    g.setAttribute('position', new Float32BufferAttribute(v, 3))
    return g
  }, [corners, direction, base])
  useEffect(() => () => chevrons?.dispose(), [chevrons])

  if (!corners || !line) return null
  return (
    <group>
      <primitive object={line} />
      {chevrons && (
        <mesh geometry={chevrons}>
          <meshBasicMaterial color={palette.reference} transparent opacity={0.75} side={2} depthWrite={false} />
        </mesh>
      )}
      {corners.map(([x, z], i) => (
        <group key={i} position={toScene(x, cornerY?.[i] ?? base, z)}>
          <mesh position={[0, 0.15, 0]}>
            <cylinderGeometry args={[0.045, 0.045, 0.3, 12]} />
            <meshStandardMaterial color={palette.reference} roughness={0.6} />
          </mesh>
        </group>
      ))}
    </group>
  )
}
