import { useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { ContactShadows } from '@react-three/drei'
import {
  BufferGeometry,
  CapsuleGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  LatheGeometry,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Quaternion,
  SphereGeometry,
  Vector2,
  Vector3,
} from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { useScene } from './SceneContext'
import { setSegment, useFatLine } from './fatLine'
import { useStudio } from '../../state/store'
import { playback } from '../../playback/controller'
import { alignmentYawRad, quatToScene, yawToSceneRotation } from '../../geometry/coordinates'
import { toEulerDeg } from '../../geometry/quat'

const UP = new Vector3(0, 1, 0)

/** Template eye height of the mannequin geometry; scaled per lap. */
const TEMPLATE_EYE = 1.6
/** Hip and shoulder pivots relative to the eye (template metres). */
const HIP_Y = -0.76
const HIP_X = 0.088
const SHOULDER_Y = -0.255
const SHOULDER_X = 0.232
/** Illustrative stride: one full gait cycle (two steps) per this many metres walked. */
const STRIDE_M = 1.45

function merged(parts: BufferGeometry[]): BufferGeometry {
  const g = mergeGeometries(parts, false)!
  parts.forEach((p) => p.dispose())
  return g
}

/**
 * A neutral mannequin in metres with the EYE (headset camera) at the origin,
 * split at hips and shoulders so an ILLUSTRATIVE gait can swing the limbs.
 * No face: without recorded orientation it does not imply a gaze direction.
 */
function buildParts() {
  const torsoProfile = [
    [0.0, -0.74], [0.15, -0.74], [0.165, -0.68], [0.14, -0.56], [0.15, -0.44],
    [0.17, -0.33], [0.165, -0.25], [0.12, -0.2], [0.06, -0.18], [0.0, -0.18],
  ].map(([r, y]) => new Vector2(r, y))
  const torso = new LatheGeometry(torsoProfile, 28)
  torso.scale(1.18, 1, 0.72)
  const neck = new CylinderGeometry(0.048, 0.055, 0.12, 16)
  neck.translate(0, -0.15, 0)
  const pelvis = new SphereGeometry(0.15, 20, 12)
  pelvis.scale(1.15, 0.5, 0.75)
  pelvis.translate(0, -0.74, 0)

  // Leg about the hip pivot: thigh+shin capsule and a foot pointing forward (scene −Z).
  const leg = new CapsuleGeometry(0.064, 0.7, 6, 16)
  leg.translate(0, -0.41, 0)
  const foot = new SphereGeometry(0.07, 16, 10)
  foot.scale(0.85, 0.45, 1.45)
  foot.translate(0, -0.815, -0.04)
  // Arm about the shoulder pivot.
  const arm = new CapsuleGeometry(0.043, 0.5, 6, 12)
  arm.translate(0, -0.27, 0)
  const hand = new SphereGeometry(0.046, 12, 10)
  hand.translate(0, -0.585, 0)
  return { torso: merged([torso, neck, pelvis]), leg: merged([leg, foot]), arm: merged([arm, hand]) }
}

const headQ = new Quaternion()
const alignQ = new Quaternion()

export function Avatar() {
  const { model, frame, palette, reducedMotion, groundY, rawHeights } = useScene()
  const showBody = useStudio((s) => s.showBody)
  const facing = useStudio((s) => s.facing)
  const gait = useStudio((s) => s.layers.gait)
  const root = useRef<Group>(null)
  const bodyGroup = useRef<Group>(null)
  const orient = useRef<Group>(null)
  const floorGroup = useRef<Group>(null)
  const halo = useRef<Mesh>(null)
  const haloDisc = useRef<Mesh>(null)
  const visor = useRef<Group>(null)
  const legs = useRef<(Group | null)[]>([])
  const arms = useRef<(Group | null)[]>([])

  const parts = useMemo(buildParts, [])
  useEffect(() => () => Object.values(parts).forEach((g) => g.dispose()), [parts])

  const dropInit = useMemo(() => new Float32Array([0, 0, 0, 0, 1, 0]), [])
  const drop = useFatLine(dropInit, { color: palette.headset, width: 1, opacity: 0.4 })
  const haloMat = useMemo(() => new MeshBasicMaterial({ color: palette.overlay, transparent: true, opacity: 0.85, side: DoubleSide, depthWrite: false }), [palette.overlay])
  const discMat = useMemo(() => new MeshBasicMaterial({ color: palette.overlay, transparent: true, opacity: 0.1, depthWrite: false }), [palette.overlay])
  const shellMat = useMemo(() => new MeshStandardMaterial({ color: palette.headset, roughness: 0.35, metalness: 0.05, transparent: true, opacity: 0.9 }), [palette.headset])
  const bodyMat = useMemo(() => new MeshStandardMaterial({ color: palette.body, roughness: 0.75, transparent: true, opacity: 0.42, depthWrite: false }), [palette.body])
  const depthMat = useMemo(() => new MeshBasicMaterial({ colorWrite: false }), [])
  useEffect(() => () => { haloMat.dispose(); discMat.dispose(); shellMat.dispose(); bodyMat.dispose(); depthMat.dispose() }, [haloMat, discMat, shellMat, bodyMat, depthMat])

  useFrame((state) => {
    if (!root.current || !floorGroup.current) return
    const okPos = Number.isFinite(frame.sx) && Number.isFinite(frame.sy) && Number.isFinite(frame.sz)
    root.current.visible = okPos
    floorGroup.current.visible = okPos
    if (!okPos) return
    // The head stays exactly at the recorded headset pose.
    root.current.position.set(frame.sx, frame.sy, frame.sz)
    floorGroup.current.position.set(frame.sx, groundY, frame.sz)
    if (drop) {
      drop.frustumCulled = false
      setSegment(drop, frame.sx, frame.sy - 0.12, frame.sz, frame.sx, groundY + 0.01, frame.sz)
    }
    // Floor view: build the ILLUSTRATIVE body down from the head to the displayed
    // floor (eye height = head Y − floor Y, kept within a plausible standing
    // range). Raw view: the lap's body height, hanging from the recorded head.
    if (bodyGroup.current) {
      const eye = rawHeights ? model.bodyEyeHeight : Math.min(2.1, Math.max(1.0, frame.sy - groundY))
      bodyGroup.current.scale.setScalar(eye / TEMPLATE_EYE)
    }

    // Head orientation: recorded quaternion > illustrative travel yaw > neutral.
    let known = false
    const hasQuat = Number.isFinite(frame.quat[0])
    if (orient.current) {
      if (facing === 'recorded' && hasQuat) {
        const [x, y, z, w] = quatToScene(frame.quat[0], frame.quat[1], frame.quat[2], frame.quat[3])
        headQ.set(x, y, z, w)
        if (model.view.aligned) headQ.premultiply(alignQ.setFromAxisAngle(UP, yawToSceneRotation(alignmentYawRad(model.view.alignment))))
        orient.current.quaternion.copy(headQ)
        known = true
      } else if (facing === 'travel' && Number.isFinite(frame.travelYaw)) {
        orient.current.quaternion.identity()
        orient.current.rotation.set(0, yawToSceneRotation(frame.travelYaw), 0)
        known = true
      } else {
        orient.current.quaternion.identity()
      }
    }
    if (bodyGroup.current) {
      // ILLUSTRATIVE torso heading: travel direction; when standing still in a
      // v1 recording, the recorded head yaw. The body never pitches or rolls.
      let yaw = 0
      if (Number.isFinite(frame.travelYaw) && (facing === 'travel' || model.v1)) yaw = yawToSceneRotation(frame.travelYaw)
      else if (model.v1 && hasQuat) yaw = yawToSceneRotation((toEulerDeg(frame.quat).yaw * Math.PI) / 180)
      bodyGroup.current.rotation.set(0, yaw, 0)
    }
    if (visor.current) visor.current.visible = known
    // Untracked: the headset turns red (the pose is Quest's held value).
    shellMat.color.set(frame.tracking === 1 ? palette.danger : palette.headset)

    // ILLUSTRATIVE gait: phase from distance walked, amplitude from derived speed.
    const speed = Number.isFinite(frame.speed) ? frame.speed : 0
    const amp = gait && model.v1 && frame.tracking !== 1 ? Math.min(1, speed / 1.3) * 0.42 : 0
    const phase = (2 * Math.PI * frame.pathS) / STRIDE_M
    const swing = amp * Math.sin(phase)
    legs.current[0]?.rotation.set(swing, 0, 0)
    legs.current[1]?.rotation.set(-swing, 0, 0)
    arms.current[0]?.rotation.set(-0.6 * swing, 0, 0.05)
    arms.current[1]?.rotation.set(0.6 * swing, 0, -0.05)

    const on = frame.overlay === 1
    if (halo.current && haloDisc.current) {
      halo.current.visible = on
      haloDisc.current.visible = on
      if (on) {
        const pulse = !reducedMotion && playback.playing ? 1 + 0.06 * Math.sin(state.clock.elapsedTime * 4.2) : 1
        halo.current.scale.setScalar(pulse)
        // v1: brighter while the overlay GameObject is active (recorded), dimmer between flashes.
        haloMat.opacity = frame.uncertain ? 0.4 : model.v1 ? (frame.active === 1 ? 0.95 : 0.35) : 0.85
      }
    }
  })

  return (
    <group>
      <group ref={root}>
        <group ref={orient}>
          {/* Measured anchor: the recorded headset camera position. */}
          <mesh>
            <sphereGeometry args={[0.03, 16, 12]} />
            <meshBasicMaterial color={palette.headsetCore} />
          </mesh>
          <mesh position={[0, 0.03, 0.06]} material={shellMat}>
            <sphereGeometry args={[0.1, 32, 24]} />
          </mesh>
          {/* Headset: visor block, face pad and strap. Visible when orientation is shown. */}
          <group ref={visor} visible={false}>
            <mesh position={[0, 0.01, -0.06]}>
              <boxGeometry args={[0.19, 0.105, 0.085]} />
              <meshStandardMaterial color="#1d2631" roughness={0.35} metalness={0.2} />
            </mesh>
            <mesh position={[0, 0.01, -0.104]}>
              <boxGeometry args={[0.16, 0.07, 0.004]} />
              <meshBasicMaterial color={palette.headset} transparent opacity={0.7} />
            </mesh>
          </group>
          <mesh rotation={[Math.PI / 2, 0, 0]} position={[0, 0.04, 0.05]}>
            <torusGeometry args={[0.108, 0.014, 10, 40]} />
            <meshStandardMaterial color="#1d2631" roughness={0.6} />
          </mesh>
        </group>
        {showBody && (
          <group ref={bodyGroup} scale={model.bodyEyeHeight / TEMPLATE_EYE}>
            {/* Depth pre-pass so the translucent body shows a single clean surface. */}
            <mesh geometry={parts.torso} material={depthMat} renderOrder={1} />
            <mesh geometry={parts.torso} material={bodyMat} renderOrder={2} />
            {[-1, 1].map((side, k) => (
              <group key={`l${side}`} position={[side * HIP_X, HIP_Y, 0]} ref={(g) => void (legs.current[k] = g)}>
                <mesh geometry={parts.leg} material={depthMat} renderOrder={1} />
                <mesh geometry={parts.leg} material={bodyMat} renderOrder={2} />
              </group>
            ))}
            {[-1, 1].map((side, k) => (
              <group key={`a${side}`} position={[side * SHOULDER_X, SHOULDER_Y, 0]} ref={(g) => void (arms.current[k] = g)}>
                <mesh geometry={parts.arm} material={depthMat} renderOrder={1} />
                <mesh geometry={parts.arm} material={bodyMat} renderOrder={2} />
              </group>
            ))}
          </group>
        )}
      </group>
      {drop && <primitive object={drop} />}
      <group ref={floorGroup}>
        {/* Exact XZ of the headset, on the track plane — what deviation is measured from. */}
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.006, 0]}>
          <ringGeometry args={[0.13, 0.16, 48]} />
          <meshBasicMaterial color={palette.headset} transparent opacity={0.95} depthWrite={false} />
        </mesh>
        <mesh ref={haloDisc} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.003, 0]} material={discMat} visible={false}>
          <circleGeometry args={[0.62, 48]} />
        </mesh>
        <mesh ref={halo} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.008, 0]} material={haloMat} visible={false}>
          <ringGeometry args={[0.52, 0.6, 64]} />
        </mesh>
        {showBody && <ContactShadows position={[0, 0.002, 0]} scale={2.2} blur={2.4} far={2.4} opacity={0.42} resolution={256} color="#000000" />}
      </group>
    </group>
  )
}
