/**
 * Centralised coordinate system for the whole replay.
 *
 * DATA FRAME (everything stored, computed, charted and exported):
 *   Corner0-relative metres, exactly as Unity logged them with
 *   Points[0].InverseTransformPoint(mainCamera.transform.position).
 *   Origin = Corner0, ground plane = X/Z, up = +Y. Quest positions are already
 *   in this frame and are never translated, rotated or scaled here.
 *
 * SCENE FRAME (three.js only):
 *   Unity is left-handed, three.js right-handed. The scene uses (x, y, -z) so
 *   that a top-down view shows +X to the right and +Z up, the same picture as
 *   Unity's top view (no mirroring). Track, trajectory, avatar, capsule and
 *   labels all go through the same functions below, so they cannot diverge.
 *
 * DIAGNOSTIC ALIGNMENT (off by default):
 *   An explicit, user-entered yaw about Corner0 followed by an X/Z translation,
 *   applied to copies for display. Raw arrays are never modified.
 */
import { TRACK, TRACK_XZ } from './trackConfig'

export { TRACK, TRACK_XZ }

export const COORDINATE_SYSTEM = {
  name: 'Corner0-relative',
  origin: 'Corner0 (0, 0, 0)',
  ground: 'X/Z',
  up: '+Y',
  units: 'm',
  source: 'Points[0].InverseTransformPoint(mainCamera.transform.position)',
} as const

/* ---------- data frame -> scene frame ---------- */

export const toSceneX = (x: number) => x
export const toSceneY = (y: number) => y
export const toSceneZ = (z: number) => -z
/** Inverse of toSceneZ (scene -> data). */
export const fromSceneZ = (sz: number) => -sz

export function toScene(x: number, y: number, z: number): [number, number, number] {
  return [toSceneX(x), toSceneY(y), toSceneZ(z)]
}

/** Interleaved scene positions for a series (y may be a constant height). */
export function seriesToScene(x: ArrayLike<number>, y: ArrayLike<number> | number, z: ArrayLike<number>): Float32Array {
  const n = x.length
  const out = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    out[i * 3] = toSceneX(x[i]!)
    out[i * 3 + 1] = toSceneY(typeof y === 'number' ? y : y[i]!)
    out[i * 3 + 2] = toSceneZ(z[i]!)
  }
  return out
}

/**
 * Unity quaternion (x, y, z, w) to the scene frame. Mirroring z is a
 * reflection, which negates the x and y quaternion components.
 */
export function quatToScene(x: number, y: number, z: number, w: number): [number, number, number, number] {
  return [-x, -y, z, w]
}

/**
 * Unity yaw (rotation about +Y, 0 = facing +Z, positive turns toward +X) to a
 * three.js rotation.y for an object whose forward is scene -Z.
 */
export const yawToSceneRotation = (unityYaw: number) => -unityYaw

/* ---------- diagnostic alignment ---------- */

export interface Alignment {
  enabled: boolean
  /** Yaw in degrees about Corner0, Unity convention (positive turns +Z toward +X). */
  yawDeg: number
  /** Translation in metres applied after the rotation. */
  dx: number
  dz: number
}

export const NO_ALIGNMENT: Alignment = Object.freeze({ enabled: false, yawDeg: 0, dx: 0, dz: 0 })

export const isActiveAlignment = (a: Alignment) => a.enabled && (a.yawDeg % 360 !== 0 || a.dx !== 0 || a.dz !== 0)

/** Align one point; identity when the alignment is disabled. */
export function alignPoint(a: Alignment, x: number, z: number): [number, number] {
  if (!a.enabled) return [x, z]
  const t = (a.yawDeg * Math.PI) / 180
  const c = Math.cos(t)
  const s = Math.sin(t)
  // Same as Quaternion.Euler(0, yaw, 0) * (x, 0, z) in Unity.
  return [x * c + z * s + a.dx, -x * s + z * c + a.dz]
}

/**
 * Aligned COPIES of an X/Z series. The inputs are never written to; when the
 * alignment is disabled the original arrays are returned unchanged.
 */
export function alignSeries(a: Alignment, x: Float64Array, z: Float64Array): { x: Float64Array; z: Float64Array } {
  if (!a.enabled) return { x, z }
  const ox = new Float64Array(x.length)
  const oz = new Float64Array(z.length)
  for (let i = 0; i < x.length; i++) {
    const [ax, az] = alignPoint(a, x[i]!, z[i]!)
    ox[i] = ax
    oz[i] = az
  }
  return { x: ox, z: oz }
}

/** Yaw offset (radians, Unity convention) the alignment adds to any heading. */
export const alignmentYawRad = (a: Alignment) => (a.enabled ? (a.yawDeg * Math.PI) / 180 : 0)

/* ---------- extents, used by diagnostics ---------- */

export interface Extent {
  minX: number
  maxX: number
  minY: number
  maxY: number
  minZ: number
  maxZ: number
}

export function extentOf(x: ArrayLike<number>, y: ArrayLike<number>, z: ArrayLike<number>): Extent {
  const e: Extent = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity }
  for (let i = 0; i < x.length; i++) {
    const a = x[i]!, b = y[i]!, c = z[i]!
    if (Number.isFinite(a)) { if (a < e.minX) e.minX = a; if (a > e.maxX) e.maxX = a }
    if (Number.isFinite(b)) { if (b < e.minY) e.minY = b; if (b > e.maxY) e.maxY = b }
    if (Number.isFinite(c)) { if (c < e.minZ) e.minZ = c; if (c > e.maxZ) e.maxZ = c }
  }
  return e
}
