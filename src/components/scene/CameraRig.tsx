import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { CameraControls } from '@react-three/drei'
import { PerspectiveCamera, Vector3 } from 'three'
import type CameraControlsImpl from 'camera-controls'
import { useScene } from './SceneContext'
import { useStudio } from '../../state/store'
import { toScene } from '../../geometry/coordinates'

const ISO_AZIMUTH = Math.PI / 5
const ISO_POLAR = 0.92
const TOP_POLAR = 0.0001

/**
 * Distance at which every corner of an axis-aligned box fits the perspective
 * frustum when viewed from (azimuth, polar) — unlike camera-controls'
 * fitToBox, this keeps the requested angles instead of snapping to an axis.
 */
function fitDistance(corners: Vector3[], center: Vector3, azimuth: number, polar: number, cam: PerspectiveCamera, pad: number) {
  const off = new Vector3(Math.sin(polar) * Math.sin(azimuth), Math.cos(polar), Math.sin(polar) * Math.cos(azimuth))
  const fwd = off.clone().negate()
  const right = new Vector3().crossVectors(fwd, new Vector3(0, 1, 0)).normalize()
  const up = new Vector3().crossVectors(right, fwd).normalize()
  const tanV = Math.tan((cam.fov * Math.PI) / 360)
  const tanH = tanV * cam.aspect
  let d = 0
  const rel = new Vector3()
  for (const c of corners) {
    rel.subVectors(c, center)
    // Extra horizontal room for the HUD and legend that overlay the canvas edges.
    const x = Math.abs(rel.dot(right)) * pad * 1.22
    const y = Math.abs(rel.dot(up)) * pad * 1.1
    const z = rel.dot(off)
    d = Math.max(d, x / tanH + z, y / tanV + z)
  }
  return { distance: Math.max(2, d), off }
}

/**
 * Camera presets on top of user-controlled orbit/zoom/pan. Transitions are
 * damped; nothing rotates on its own. Follow keeps the current angle and only
 * slides the target with the head.
 */
export function CameraRig() {
  const { model, frame, track, groundY } = useScene()
  const camera = useStudio((s) => s.camera)
  const ref = useRef<CameraControlsImpl>(null)
  const cam = useThree((s) => s.camera) as PerspectiveCamera
  const aspect = useThree((s) => s.size.width / Math.max(1, s.size.height))

  const box = useMemo(() => {
    const b = model.bounds
    const minY = Math.min(0, groundY, b.minY)
    const pad = 0.6
    // Box corners mapped through the shared transform, then normalised to min/max.
    const p0 = toScene(b.minX - pad, minY, b.minZ - pad)
    const p1 = toScene(b.maxX + pad, Math.max(b.maxY, 0.5), b.maxZ + pad)
    const lo = new Vector3(Math.min(p0[0], p1[0]), Math.min(p0[1], p1[1]), Math.min(p0[2], p1[2]))
    const hi = new Vector3(Math.max(p0[0], p1[0]), Math.max(p0[1], p1[1]), Math.max(p0[2], p1[2]))
    const corners: Vector3[] = []
    for (const x of [lo.x, hi.x]) for (const y of [lo.y, hi.y]) for (const z of [lo.z, hi.z]) corners.push(new Vector3(x, y, z))
    return { corners, center: lo.clone().add(hi).multiplyScalar(0.5), radius: lo.distanceTo(hi) / 2 }
  }, [model.bounds, groundY])

  const frameAt = (c: CameraControlsImpl, azimuth: number, polar: number, animate: boolean) => {
    cam.aspect = aspect
    const { distance, off } = fitDistance(box.corners, box.center, azimuth, polar, cam, 1.16)
    const p = box.center.clone().addScaledVector(off, distance)
    void c.setLookAt(p.x, p.y, p.z, box.center.x, box.center.y, box.center.z, animate)
  }

  // Apply a preset when requested (and when the lap/track framing changes).
  const lastNonce = useRef(-1)
  useEffect(() => {
    const c = ref.current
    if (!c) return
    const animate = lastNonce.current !== -1
    lastNonce.current = camera.nonce
    if (camera.preset === 'iso') {
      frameAt(c, ISO_AZIMUTH, ISO_POLAR, animate)
    } else if (camera.preset === 'top') {
      frameAt(c, 0, TOP_POLAR, animate)
    } else if (camera.preset === 'follow') {
      const dist = Math.min(9, Math.max(4.5, box.radius * 0.45))
      // First framing (Follow is the default view) starts from the isometric angle.
      void c.rotateTo(animate ? c.azimuthAngle : ISO_AZIMUTH, 0.95, animate)
      void c.dollyTo(dist, animate)
      void c.moveTo(frame.sx, frame.sy - 0.5, frame.sz, animate)
    }
    // 'free' leaves the view exactly where it is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera.nonce, camera.preset, box, track])

  useEffect(() => {
    const c = ref.current
    if (!c || camera.fit === 0) return
    frameAt(c, c.azimuthAngle, c.polarAngle, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera.fit])

  useFrame(() => {
    const c = ref.current
    if (!c || camera.preset !== 'follow') return
    void c.moveTo(frame.sx, frame.sy - 0.5, frame.sz, true)
  }, -10)

  return (
    <CameraControls
      ref={ref}
      makeDefault
      smoothTime={0.32}
      draggingSmoothTime={0.12}
      maxPolarAngle={Math.PI / 2 - 0.04}
      minDistance={1.2}
      maxDistance={220}
    />
  )
}
