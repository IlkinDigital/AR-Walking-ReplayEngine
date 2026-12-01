/**
 * Quaternion and transform helpers in the UNITY data frame (left-handed,
 * +Y up, +Z forward). Quaternions are (x, y, z, w) tuples.
 *
 * The algebra (Hamilton product, q·v·q*) is the same in either handedness;
 * only the interpretation of the sign of an angle differs. Conversion to the
 * right-handed three.js scene is done ONLY in geometry/coordinates.ts.
 */

export type Vec3 = [number, number, number]
export type Quat = [number, number, number, number]

export const IDENTITY: Quat = [0, 0, 0, 1]
const DEG = Math.PI / 180

export const isFiniteQuat = (q: ArrayLike<number>, o = 0) =>
  Number.isFinite(q[o]!) && Number.isFinite(q[o + 1]!) && Number.isFinite(q[o + 2]!) && Number.isFinite(q[o + 3]!)

export function quatLength(q: ArrayLike<number>, o = 0): number {
  return Math.hypot(q[o]!, q[o + 1]!, q[o + 2]!, q[o + 3]!)
}

export function normalize(q: Quat): Quat {
  const l = Math.hypot(q[0], q[1], q[2], q[3])
  if (!(l > 1e-9)) return [Number.NaN, Number.NaN, Number.NaN, Number.NaN]
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l]
}

/** Hamilton product a·b (apply b first, then a — same as Unity's a * b). */
export function mul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a
  const [bx, by, bz, bw] = b
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ]
}

export const conjugate = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]]

/** Rotate v by unit quaternion q (Unity's q * v). */
export function rotate(q: Quat, v: Vec3): Vec3 {
  const [x, y, z, w] = q
  // t = 2 * cross(q.xyz, v); v' = v + w * t + cross(q.xyz, t)
  const tx = 2 * (y * v[2] - z * v[1])
  const ty = 2 * (z * v[0] - x * v[2])
  const tz = 2 * (x * v[1] - y * v[0])
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)]
}

/** Unity Quaternion.Euler(x, y, z) in degrees: Z, then X, then Y (q = qy·qx·qz). */
export function fromEulerDeg(xDeg: number, yDeg: number, zDeg: number): Quat {
  const hx = (xDeg * DEG) / 2, hy = (yDeg * DEG) / 2, hz = (zDeg * DEG) / 2
  const qx: Quat = [Math.sin(hx), 0, 0, Math.cos(hx)]
  const qy: Quat = [0, Math.sin(hy), 0, Math.cos(hy)]
  const qz: Quat = [0, 0, Math.sin(hz), Math.cos(hz)]
  return mul(qy, mul(qx, qz))
}

export interface EulerDeg {
  /** Rotation about +X. Positive tilts the forward vector DOWN (Unity convention). */
  pitch: number
  /** Rotation about +Y. 0 = facing +Z; positive turns toward +X. Range (-180, 180]. */
  yaw: number
  /** Rotation about +Z. */
  roll: number
}

/**
 * Unity-style eulerAngles (pitch = x, yaw = y, roll = z) of a unit quaternion,
 * as signed degrees. Inverse of fromEulerDeg away from gimbal lock.
 */
export function toEulerDeg(q: ArrayLike<number>, o = 0): EulerDeg {
  const x = q[o]!, y = q[o + 1]!, z = q[o + 2]!, w = q[o + 3]!
  const r02 = 2 * (x * z + y * w)
  const r22 = 1 - 2 * (x * x + y * y)
  const r10 = 2 * (x * y + z * w)
  const r11 = 1 - 2 * (x * x + z * z)
  const r12 = 2 * (y * z - x * w)
  const pitch = Math.asin(Math.max(-1, Math.min(1, -r12))) / DEG
  const yaw = Math.atan2(r02, r22) / DEG
  const roll = Math.atan2(r10, r11) / DEG
  return { pitch, yaw, roll }
}

/** Unity Quaternion.LookRotation(forward) with world up, roll 0. */
export function lookRotation(f: Vec3): Quat {
  const len = Math.hypot(f[0], f[1], f[2])
  if (!(len > 1e-9)) return IDENTITY
  const yaw = Math.atan2(f[0], f[2]) / DEG
  const pitch = -Math.asin(Math.max(-1, Math.min(1, f[1] / len))) / DEG
  return fromEulerDeg(pitch, yaw, 0)
}

/** Angle in degrees between two unit quaternions (short path). NaN if either is invalid. */
export function angleBetweenDeg(a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number): number {
  if (!isFiniteQuat(a, ao) || !isFiniteQuat(b, bo)) return Number.NaN
  const d = Math.abs(a[ao]! * b[bo]! + a[ao + 1]! * b[bo + 1]! + a[ao + 2]! * b[bo + 2]! + a[ao + 3]! * b[bo + 3]!)
  return (2 * Math.acos(Math.min(1, d))) / DEG
}

export interface Pose {
  position: Vec3
  rotation: Quat
  scale: Vec3
}

/** Unity Transform.TransformPoint: world = p + R · (s ⊙ local). */
export function transformPoint(t: Pose, local: Vec3): Vec3 {
  const r = rotate(t.rotation, [local[0] * t.scale[0], local[1] * t.scale[1], local[2] * t.scale[2]])
  return [t.position[0] + r[0], t.position[1] + r[1], t.position[2] + r[2]]
}

/** Unity Transform.InverseTransformPoint: local = (R⁻¹ · (world − p)) ⊘ s. */
export function inverseTransformPoint(t: Pose, world: Vec3): Vec3 {
  const r = rotate(conjugate(t.rotation), [world[0] - t.position[0], world[1] - t.position[1], world[2] - t.position[2]])
  return [r[0] / t.scale[0], r[1] / t.scale[1], r[2] / t.scale[2]]
}

/** Rotation relative to a parent: R_parent⁻¹ · R_world. */
export const relativeRotation = (parent: Quat, world: Quat): Quat => mul(conjugate(parent), world)

/** Wrap degrees to (-180, 180]. */
export function wrapDeg(d: number): number {
  if (!Number.isFinite(d)) return d
  let v = ((d + 180) % 360 + 360) % 360 - 180
  if (v === -180) v = 180
  return v
}
