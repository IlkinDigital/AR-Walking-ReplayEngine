import { useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { CanvasTexture, DoubleSide, Group, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace, Vector3 } from 'three'
import { useScene } from './SceneContext'
import { setSegment, useFatLine } from './fatLine'
import type { OverlayConfig } from '../../data/types'

/**
 * In-scene marker for the overlay manager being ON: a screen-like panel that
 * floats beside the participant's head, facing the camera. Its face follows
 * the logged configuration (BSOD blue / white; square, wide or tall), so the
 * condition is readable in the viewport.
 *
 * It is shown for the whole recorded overlay-active interval. Legacy CSVs log
 * manager state changes only, so there the panel does not blink. For
 * labchase_replay_v1 sessions the face follows the recorded GameObject state
 * (OVERLAY_VISIBILITY_TOGGLE), i.e. Unity state changes, not measured photon
 * onset. In both cases it is a marker beside the head, NOT a calibrated
 * reconstruction of the stimulus in the participant's field of view.
 */

/** Panel size in metres for each orientation (a marker, not the true angular size). */
function panelSize(c: OverlayConfig | null): [number, number] {
  if (!c) return [0.56, 0.56]
  if (c.orientation === 'Horizontal') return [0.8, 0.4]
  if (c.orientation === 'Vertical') return [0.4, 0.8]
  return [0.56, 0.56]
}

function screenTexture(c: OverlayConfig | null, w: number, h: number): CanvasTexture {
  const px = 160
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(px * (w / Math.max(w, h)))
  canvas.height = Math.round(px * (h / Math.max(w, h)))
  const g = canvas.getContext('2d')!
  const W = canvas.width
  const H = canvas.height
  if (c?.screen === 'BSOD') {
    g.fillStyle = '#0a5bd3'
    g.fillRect(0, 0, W, H)
    g.fillStyle = '#ffffff'
    g.font = `500 ${Math.round(Math.min(W, H) * 0.38)}px Roboto, sans-serif`
    g.textBaseline = 'top'
    g.fillText(':(', W * 0.12, H * 0.1)
    g.globalAlpha = 0.85
    const bar = Math.max(3, Math.round(Math.min(W, H) * 0.045))
    for (let i = 0; i < 3; i++) g.fillRect(W * 0.12, H * (0.6 + i * 0.1), W * (i === 2 ? 0.4 : 0.72), bar)
  } else if (c?.screen === 'WHITE') {
    g.fillStyle = '#f4f4f4'
    g.fillRect(0, 0, W, H)
  } else if (c?.screen === 'NONE') {
    // Recorded overlay_screen = None: an empty frame, no content.
    g.fillStyle = '#202020'
    g.fillRect(0, 0, W, H)
    g.fillStyle = '#8a8a8a'
    g.font = `500 ${Math.round(Math.min(W, H) * 0.16)}px Roboto, sans-serif`
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.fillText('no screen', W / 2, H / 2)
  } else {
    // Screen type not in the marker: neutral grey with a question mark.
    g.fillStyle = '#5a5a5a'
    g.fillRect(0, 0, W, H)
    g.fillStyle = '#d0d0d0'
    g.font = `600 ${Math.round(Math.min(W, H) * 0.5)}px Roboto, sans-serif`
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.fillText('?', W / 2, H / 2)
  }
  const tex = new CanvasTexture(canvas)
  tex.colorSpace = SRGBColorSpace
  return tex
}

const right = new Vector3()
const up = new Vector3()

export function OverlayScreen() {
  const { frame, palette, configs, model } = useScene()
  const v1 = model.v1 !== null
  const group = useRef<Group>(null)
  const face = useRef<Mesh>(null)
  const frameMesh = useRef<Mesh>(null)
  const lastConfig = useRef(-2)

  // One geometry, rescaled per orientation; textures cached per configuration.
  const plane = useMemo(() => new PlaneGeometry(1, 1), [])
  const faceMat = useMemo(() => new MeshBasicMaterial({ side: DoubleSide, transparent: true, opacity: 0.96, toneMapped: false }), [])
  const borderMat = useMemo(() => new MeshBasicMaterial({ color: palette.overlay, side: DoubleSide, toneMapped: false }), [palette.overlay])
  const textures = useMemo(() => new Map<number, CanvasTexture>(), [configs])
  useEffect(
    () => () => {
      lastConfig.current = -2
      textures.forEach((t) => t.dispose())
      textures.clear()
    },
    [textures],
  )
  useEffect(() => () => { plane.dispose(); faceMat.dispose() }, [plane, faceMat])
  useEffect(() => () => borderMat.dispose(), [borderMat])

  const leaderInit = useMemo(() => new Float32Array([0, 0, 0, 0, 1, 0]), [])
  const leader = useFatLine(leaderInit, { color: palette.overlay, width: 1.5, opacity: 0.8 })

  useFrame(({ camera }) => {
    const g = group.current
    if (!g || !face.current || !frameMesh.current) return
    const on = frame.overlay === 1
    g.visible = on
    if (leader) leader.visible = on
    if (!on) {
      frame.panel = null
      return
    }
    const cfg = frame.config >= 0 ? configs[frame.config] ?? null : null
    const [w, h] = panelSize(cfg)
    if (lastConfig.current !== frame.config) {
      lastConfig.current = frame.config
      let tex = textures.get(frame.config)
      if (!tex) {
        tex = screenTexture(cfg, w, h)
        textures.set(frame.config, tex)
      }
      faceMat.map = tex
      faceMat.needsUpdate = true
      face.current.scale.set(w, h, 1)
      frameMesh.current.scale.set(w + 0.05, h + 0.05, 1)
    }
    // v1: the face is lit only while the overlay GameObject is recorded active,
    // so individual flashes show; between flashes only the amber frame remains.
    faceMat.opacity = frame.uncertain ? 0.55 : v1 ? (frame.active === 1 ? 0.96 : frame.active === 0 ? 0.08 : 0.4) : 0.96

    // Beside the head, to the camera's right, always facing the camera. It grows
    // with camera distance so it stays readable in overview shots.
    right.setFromMatrixColumn(camera.matrixWorld, 0)
    up.setFromMatrixColumn(camera.matrixWorld, 1)
    const dist = Math.hypot(camera.position.x - frame.sx, camera.position.y - frame.sy, camera.position.z - frame.sz)
    const k = Math.min(5, Math.max(1, dist / 8))
    g.scale.setScalar(k)
    const off = (0.32 + w / 2) * k
    const lift = 0.08 * k
    const px = frame.sx + right.x * off + up.x * lift
    const py = frame.sy + right.y * off + up.y * lift
    const pz = frame.sz + right.z * off + up.z * lift
    g.position.set(px, py, pz)
    g.quaternion.copy(camera.quaternion)
    const top = (h / 2 + 0.13) * k
    frame.panel = [px + up.x * top, py + up.y * top, pz + up.z * top]

    if (leader) {
      leader.frustumCulled = false
      const half = (w / 2 + 0.025) * k
      setSegment(leader, frame.sx + right.x * 0.11, frame.sy + right.y * 0.11, frame.sz + right.z * 0.11, px - right.x * half, py - right.y * half, pz - right.z * half)
    }
  })

  return (
    <>
      {leader && <primitive object={leader} />}
      <group ref={group} visible={false}>
        {/* Amber frame = the overlay-active colour used everywhere else. */}
        <mesh ref={frameMesh} geometry={plane} material={borderMat} renderOrder={3} />
        <mesh ref={face} geometry={plane} material={faceMat} position={[0, 0, 0.002]} renderOrder={4} />
      </group>
    </>
  )
}
