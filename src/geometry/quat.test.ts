import { describe, expect, test } from 'vitest'
import { Quaternion, Vector3 } from 'three'
import { fromEulerDeg, inverseTransformPoint, lookRotation, mul, rotate, toEulerDeg, transformPoint, wrapDeg, type Quat, type Vec3 } from './quat'
import { quatToScene, toScene } from './coordinates'

const close = (a: number, b: number, eps = 1e-9) => expect(Math.abs(a - b)).toBeLessThan(eps)
const closeV = (a: ArrayLike<number>, b: ArrayLike<number>, eps = 1e-9) => {
  for (let i = 0; i < b.length; i++) close(a[i]!, b[i]!, eps)
}

describe('Unity quaternion conventions', () => {
  test('yaw +90° turns forward (+Z) toward +X', () => {
    closeV(rotate(fromEulerDeg(0, 90, 0), [0, 0, 1]), [1, 0, 0])
  })
  test('pitch +30° tilts forward DOWN (Unity convention)', () => {
    const f = rotate(fromEulerDeg(30, 0, 0), [0, 0, 1])
    close(f[1], -Math.sin(Math.PI / 6))
    close(f[2], Math.cos(Math.PI / 6))
  })
  test('Euler order is Z, then X, then Y (q = qy·qx·qz)', () => {
    const q = fromEulerDeg(20, 40, 10)
    const manual = mul(fromEulerDeg(0, 40, 0), mul(fromEulerDeg(20, 0, 0), fromEulerDeg(0, 0, 10)))
    closeV(q, manual)
  })
  test('toEulerDeg inverts fromEulerDeg', () => {
    for (const [x, y, z] of [[10, 20, 30], [-45, 170, -5], [80, -120, 60], [0, 0, 0]] as Vec3[]) {
      const e = toEulerDeg(fromEulerDeg(x, y, z))
      close(e.pitch, x, 1e-7)
      close(e.yaw, y, 1e-7)
      close(e.roll, z, 1e-7)
    }
  })
  test('lookRotation points +Z along the requested direction', () => {
    const d: Vec3 = [3, -1, 2]
    const f = rotate(lookRotation(d), [0, 0, 1])
    const l = Math.hypot(...d)
    closeV(f, [d[0] / l, d[1] / l, d[2] / l], 1e-9)
  })
  test('TransformPoint and InverseTransformPoint round-trip with rotation and scale', () => {
    const pose = { position: [-3.864, 0.72, 1.5] as Vec3, rotation: fromEulerDeg(0, 30, 0), scale: [2, 2, 2] as Vec3 }
    const p: Vec3 = [1.2, 0.3, -4]
    closeV(inverseTransformPoint(pose, transformPoint(pose, p)), p)
  })
  test('wrapDeg', () => {
    expect(wrapDeg(190)).toBe(-170)
    expect(wrapDeg(-180)).toBe(180)
    expect(wrapDeg(540)).toBe(180)
  })
})

describe('Unity → three.js conversion (Z reflection)', () => {
  const unityToThree = (v: Vec3) => new Vector3(...toScene(v[0], v[1], v[2]))
  const qThree = (q: Quat) => new Quaternion(...quatToScene(q[0], q[1], q[2], q[3]))

  test('rotate-then-convert equals convert-then-rotate for arbitrary rotations', () => {
    const rots: Quat[] = [fromEulerDeg(0, 90, 0), fromEulerDeg(30, 0, 0), fromEulerDeg(0, 0, 45), fromEulerDeg(-20, 135, 70), fromEulerDeg(65, -40, -10)]
    const vecs: Vec3[] = [[0, 0, 1], [1, 0, 0], [0, 1, 0], [0.3, -0.7, 2.1]]
    for (const q of rots) {
      for (const v of vecs) {
        const expected = unityToThree(rotate(q, v))
        const got = unityToThree(v).applyQuaternion(qThree(q))
        closeV(got.toArray(), expected.toArray(), 1e-12)
      }
    }
  })
  test('a head yawed +90° in Unity faces scene +X (Unity forward +Z is scene −Z)', () => {
    const fwd = new Vector3(0, 0, -1).applyQuaternion(qThree(fromEulerDeg(0, 90, 0)))
    closeV(fwd.toArray(), [1, 0, 0], 1e-12)
  })
  test('a head pitched down in Unity points down in the scene', () => {
    const fwd = new Vector3(0, 0, -1).applyQuaternion(qThree(fromEulerDeg(30, 0, 0)))
    expect(fwd.y).toBeLessThan(0)
  })
  test('reflecting positions without the quaternion would be wrong', () => {
    // Guard against the classic bug: leaving quaternions unchanged.
    const q = fromEulerDeg(0, 90, 0)
    const wrong = new Vector3(0, 0, -1).applyQuaternion(new Quaternion(q[0], q[1], q[2], q[3]))
    expect(Math.abs(wrong.x - 1)).toBeGreaterThan(1)
  })
})
