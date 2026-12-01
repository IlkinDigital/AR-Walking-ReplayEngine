import { describe, expect, test } from 'vitest'
import { reconstructBox, type ColliderRecord } from './geometry'
import { buildV1Session } from './session'
import { csv, file, rectCorners, walkSamples } from './testkit'
import { fromEulerDeg } from '../../geometry/quat'

const box = (p: Partial<ColliderRecord>): ColliderRecord => ({
  segmentIndex: 0,
  name: 'Lane',
  type: 'BoxCollider',
  enabled: 1,
  position: [10, 0, 0.6],
  rotation: fromEulerDeg(0, 90, 0),
  lossyScale: [1, 1, 1],
  boxCenter: [0, 1, 0],
  boxSize: [1.2, 2, 20],
  line: 2,
  ...p,
})

describe('runtime track geometry (corners.csv)', () => {
  test('uses corner0_local_* as recorded, per lap, and never re-subtracts Corner0', () => {
    // Corner0 sits far from the world origin; local coordinates must be used unchanged.
    const pose = { corner0_world_x: -3.864, corner0_world_y: 0.72, corner0_world_z: 0 }
    const c1 = rectCorners(1, 36.534, 14.7, 0, pose).map((r) => ({ ...r, world_x: Number(r.corner0_local_x) - 3.864, world_y: 0.72, world_z: r.corner0_local_z }))
    const c2 = rectCorners(2, 30, 12, 1).map((r) => ({ ...r }))
    const s = buildV1Session([file('samples', csv('samples', walkSamples(100, { lapId: (i) => (i < 50 ? 1 : 2) }))), file('corners', csv('corners', [...c1, ...c2]))])
    const g1 = s.geometry.get(1)!, g2 = s.geometry.get(2)!
    expect(g1.corners[2]!.local).toEqual([36.534, 0, 14.7])
    expect(g1.sides).toEqual([14.7, 36.534, 14.7, 36.534])
    expect(g2.sides).toEqual([12, 30, 12, 30])
    expect(g1.issues).toEqual([])
    expect(g1.capsuleStart).toEqual([2.4384, 1.1, 0])
  })
  test('world corners inconsistent with Corner0 pose × local are flagged', () => {
    const c = rectCorners(1, 10, 5).map((r, i) => (i === 2 ? { ...r, world_x: 99 } : r))
    const s = buildV1Session([file('samples', csv('samples', walkSamples(10))), file('corners', csv('corners', c))])
    expect(s.geometry.get(1)!.issues.join(' ')).toMatch(/coordinate frames inconsistent/)
  })
  test('non-unit Corner0 scale is flagged (units are no longer metres)', () => {
    const c = rectCorners(1, 10, 5, 0, { corner0_world_scale_x: 2, corner0_world_scale_y: 2, corner0_world_scale_z: 2 }).map((r) => ({ ...r, world_x: 2 * Number(r.corner0_local_x), world_z: 2 * Number(r.corner0_local_z) }))
    const s = buildV1Session([file('samples', csv('samples', walkSamples(10))), file('corners', csv('corners', c))])
    expect(s.geometry.get(1)!.issues.join(' ')).toMatch(/not metres/)
  })
})

describe('centerline collider reconstruction', () => {
  test('a BoxCollider rotated 90° yields a centerline along +X through its centre', () => {
    const b = reconstructBox(box({}), [1, 1, 1])
    if (typeof b === 'string') throw new Error(b)
    expect(b.center[0]).toBeCloseTo(10, 9)
    expect(b.center[1]).toBeCloseTo(1, 9)
    expect(b.width).toBeCloseTo(1.2, 9)
    const xs = [b.a[0], b.b[0]].sort((p, q) => p - q)
    expect(xs[0]).toBeCloseTo(0, 9)
    expect(xs[1]).toBeCloseTo(20, 9)
    expect(b.a[2]).toBeCloseTo(0.6, 9)
  })
  test('lossy scale and Corner0 scale are applied to the box size', () => {
    const b = reconstructBox(box({ lossyScale: [2, 2, 2] }), [2, 2, 2])
    if (typeof b === 'string') throw new Error(b)
    expect(b.width).toBeCloseTo(1.2, 9)
    const b2 = reconstructBox(box({ lossyScale: [1, 1, 2] }), [1, 1, 1])
    if (typeof b2 === 'string') throw new Error(b2)
    expect(Math.hypot(b2.b[0] - b2.a[0], b2.b[2] - b2.a[2])).toBeCloseTo(40, 9)
  })
  test('the geometry is NOT invented when it cannot be reconstructed', () => {
    expect(reconstructBox(box({ type: 'MeshCollider' }), [1, 1, 1])).toMatch(/only BoxCollider/)
    expect(reconstructBox(box({ boxSize: [Number.NaN, 2, 20] }), [1, 1, 1])).toMatch(/box_size/)
    expect(reconstructBox(box({}), [1, 2, 1])).toMatch(/non-uniform/)
    expect(reconstructBox(box({}), null)).toMatch(/scale unknown/)
    expect(reconstructBox(box({ boxSize: [5, 2, 5] }), [1, 1, 1])).toMatch(/ambiguous/)
  })
})
