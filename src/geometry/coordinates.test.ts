/**
 * Coordinate-system guarantees for the replay: Corner0 origin, exact track
 * dimensions, consistent X/Z axes, no second transform of Quest positions,
 * correct deviation against the route, and a diagnostic alignment that never
 * touches raw measurements.
 */
import { describe, expect, it } from 'vitest'
import { TRACK, TRACK_XZ, UNITY_WORLD_CORNERS } from './trackConfig'
import { alignPoint, alignSeries, COORDINATE_SYSTEM, fromSceneZ, NO_ALIGNMENT, quatToScene, seriesToScene, toScene, type Alignment } from './coordinates'
import { CANONICAL_TRACK, closestReference } from './track'
import { constantSpeedCapsule } from './simulatedCapsule'
import { parseQuestCsv } from '../data/questParser'
import { splitLaps } from '../data/laps'
import { buildLapModel } from '../state/lapModel'
import { computeFrame, createFrameState } from '../components/scene/frame'
import { coordinateObservations } from '../components/panels/Diagnostics'
import { extentOf } from './coordinates'

describe('canonical LabChase track', () => {
  it('has Corner0 at the origin', () => {
    expect(TRACK.corners[0]).toEqual({ id: 'Corner0', x: 0, y: 0, z: 0 })
    expect(COORDINATE_SYSTEM.name).toBe('Corner0-relative')
  })

  it('is exactly 36.534 m along X by 14.7 m along Z', () => {
    expect(TRACK.width).toBe(36.534)
    expect(TRACK.depth).toBe(14.7)
    const [c0, c1, c2, c3] = TRACK.corners
    expect(c3.x - c0.x).toBe(36.534)
    expect(c1.z - c0.z).toBe(14.7)
    expect(c2).toMatchObject({ x: 36.534, z: 14.7 })
  })

  it('uses consistent axes: Corner1 differs from Corner0 only in Z, Corner3 only in X, all on y = 0', () => {
    const [c0, c1, c2, c3] = TRACK.corners
    expect([c1.x, c1.y]).toEqual([c0.x, c0.y])
    expect([c3.z, c3.y]).toEqual([c0.z, c0.y])
    expect([c2.x, c2.z]).toEqual([c3.x, c1.z])
    expect(TRACK.corners.every((c) => c.y === 0)).toBe(true)
  })

  it('equals the Unity Inspector positions minus Corner0, and never uses the world X 32.67', () => {
    const o = UNITY_WORLD_CORNERS[0]
    UNITY_WORLD_CORNERS.forEach((w, i) => {
      expect(w.x - o.x).toBeCloseTo(TRACK.corners[i]!.x, 9)
      expect(w.y - o.y).toBeCloseTo(TRACK.corners[i]!.y, 9)
      expect(w.z - o.z).toBeCloseTo(TRACK.corners[i]!.z, 9)
    })
    expect(TRACK_XZ.flat()).not.toContain(32.67)
    expect(CANONICAL_TRACK.corners).toEqual(TRACK_XZ)
  })

  it('puts the known capsule start 2.4384 m along +X, and the simulation starts there', () => {
    expect(TRACK.capsuleStart).toEqual({ x: 2.4384, y: 0, z: 0 })
    const sim = constantSpeedCapsule(Float64Array.from([0, 10]), CANONICAL_TRACK.corners)
    expect([sim[0], sim[1], sim[2]]).toEqual([TRACK.capsuleStart.x, 0, TRACK.capsuleStart.z])
  })

  it('moves the simulated capsule counter-clockwise: +X toward Corner3, then +Z, then back along −X', () => {
    expect(TRACK.direction).toBe('counter-clockwise')
    expect(TRACK.travelOrder).toEqual(['Corner0', 'Corner3', 'Corner2', 'Corner1'])
    const perim = 2 * (TRACK.width + TRACK.depth)
    // Positions at 10 m, 40 m and 60 m along the path from the start.
    const t = Float64Array.from([0, 10, 40, 60, perim])
    const p = constantSpeedCapsule(t, CANONICAL_TRACK.corners)
    expect([p[3], p[5]]).toEqual([expect.closeTo(2.4384 + 10, 9), 0])
    expect([p[6], p[8]]).toEqual([TRACK.width, expect.closeTo(40 - (TRACK.width - 2.4384), 9)])
    expect([p[9], p[11]]).toEqual([expect.closeTo(TRACK.width - (60 - (TRACK.width - 2.4384) - TRACK.depth), 9), TRACK.depth])
    // Signed area of the travelled loop is positive: counter-clockwise seen from above.
    let area = 0
    const pts = Array.from({ length: 200 }, (_, i) => constantSpeedCapsule(Float64Array.from([0, (i / 199) * 100, 100]), CANONICAL_TRACK.corners).subarray(3, 6))
    for (let i = 0; i < pts.length - 1; i++) area += pts[i]![0]! * pts[i + 1]![2]! - pts[i + 1]![0]! * pts[i]![2]!
    expect(area / 2).toBeGreaterThan(0)
  })
})

describe('Quest positions are not transformed a second time', () => {
  const csv =
    'Time,Position.x,Position.y,Position.z,Start/Stop\n' +
    '10-00-00.000,1.25,1.61,2.5,Start\n' +
    '10-00-01.000,-3.5,0.92,7.75,\n' +
    '10-00-02.000,20,1.7,14.2,Stop\n'
  const s = parseQuestCsv(csv)
  const lap = splitLaps(s.lapMarker, s.line, true).laps[0]!

  it('parses positions exactly as logged (no Corner0 offset, no world conversion)', () => {
    expect(Array.from(s.position.x)).toEqual([1.25, -3.5, 20])
    expect(Array.from(s.position.y)).toEqual([1.61, 0.92, 1.7])
    expect(Array.from(s.position.z)).toEqual([2.5, 7.75, 14.2])
  })

  it('keeps raw values in the lap model and draws them at the recorded height', () => {
    const m = buildLapModel(s, lap, CANONICAL_TRACK, null)
    expect(Array.from(m.x)).toEqual([1.25, -3.5, 20])
    expect(Array.from(m.y)).toEqual([1.61, 0.92, 1.7])
    expect(m.view.x).toBe(m.x)
    expect(m.view.z).toBe(m.z)
    const scene = seriesToScene(m.view.x, m.y, m.view.z)
    // Only the documented handedness flip: (x, y, z) -> (x, y, -z).
    expect(Array.from(scene)).toEqual(Array.from(Float32Array.from([1.25, 1.61, -2.5, -3.5, 0.92, -7.75, 20, 1.7, -14.2])))
  })

  it('places the avatar at the recorded position at each sample time', () => {
    const m = buildLapModel(s, lap, CANONICAL_TRACK, null)
    const f = createFrameState()
    for (let i = 0; i < m.n; i++) {
      computeFrame(m, CANONICAL_TRACK.corners, m.t[i]!, null, f)
      expect([f.ux, f.uy, f.uz]).toEqual([m.x[i], m.y[i], m.z[i]])
      expect([f.sx, f.sy, fromSceneZ(f.sz)]).toEqual([m.x[i], m.y[i], m.z[i]])
    }
  })

  it('maps track and trajectory through the same function (no relative mirroring)', () => {
    const corner2 = toScene(36.534, 0, 14.7)
    const head = toScene(36.534, 1.6, 14.7)
    expect([head[0], head[2]]).toEqual([corner2[0], corner2[2]])
    // Top-down view: +X right, +Z up (scene -Z). Corner3 is right of Corner0; Corner1 is "up".
    expect(toScene(36.534, 0, 0)[0]).toBeGreaterThan(toScene(0, 0, 0)[0])
    expect(toScene(0, 0, 14.7)[2]).toBeLessThan(toScene(0, 0, 0)[2])
  })

  it('reflects quaternions consistently with the z flip', () => {
    // A 90° yaw in Unity (+Z turns to +X) must turn scene forward (-Z) to +X.
    const h = Math.SQRT1_2
    expect(quatToScene(0, h, 0, h)).toEqual([-0, -h, 0, h])
  })
})

describe('horizontal deviation against the LabChase route', () => {
  const c = CANONICAL_TRACK.corners
  it('measures XZ distance to the nearest edge segment, ignoring height', () => {
    const r = closestReference([18, 18, 18, 0.5, -2, 40, 38], [0, 0.6, 15.5, 7, 7, 16, -1], c)
    expect(Array.from(r.dist)).toEqual([0, 0.6, 0.8, 0.5, 2, Math.hypot(40 - 36.534, 16 - 14.7), Math.hypot(38 - 36.534, 1)].map((v) => expect.closeTo(v, 9)))
    expect(Array.from(r.signed).slice(1, 5)).toEqual([-0.6, 0.8, -0.5, 2].map((v) => expect.closeTo(v, 9)))
  })
})

describe('diagnostic alignment', () => {
  const on = (p: Partial<Alignment>): Alignment => ({ ...NO_ALIGNMENT, enabled: true, ...p })

  it('is the identity when disabled, even with parameters set', () => {
    expect(alignPoint({ enabled: false, yawDeg: 90, dx: 5, dz: 5 }, 3, 4)).toEqual([3, 4])
  })

  it('rotates about Corner0 in the Unity yaw convention, then translates', () => {
    const [x90, z90] = alignPoint(on({ yawDeg: 90 }), 0, 1)
    expect(x90).toBeCloseTo(1)
    expect(z90).toBeCloseTo(0)
    const [x, z] = alignPoint(on({ yawDeg: 180, dx: 1, dz: -2 }), 3, 4)
    expect(x).toBeCloseTo(-2)
    expect(z).toBeCloseTo(-6)
  })

  it('never overwrites raw arrays and keeps raw deviation separate', () => {
    const s = parseQuestCsv('Time,Position.x,Position.y,Position.z,Start/Stop\n10-00-00.000,-10,1.6,-0.5,Start\n10-00-01.000,-20,1.6,-0.5,\n10-00-02.000,-30,1.6,-14,Stop\n')
    const lap = splitLaps(s.lapMarker, s.line, true).laps[0]!
    const rawX = Array.from(s.position.x), rawZ = Array.from(s.position.z)
    const plain = buildLapModel(s, lap, CANONICAL_TRACK, null)
    const aligned = buildLapModel(s, lap, CANONICAL_TRACK, null, on({ yawDeg: 180 }))

    expect(Array.from(s.position.x)).toEqual(rawX)
    expect(Array.from(s.position.z)).toEqual(rawZ)
    expect(Array.from(aligned.x)).toEqual(rawX)
    expect(aligned.view.x).not.toBe(aligned.x)
    expect(Array.from(aligned.view.x).map((v) => Math.round(v * 1e9) / 1e9)).toEqual([10, 20, 30])

    // Raw deviation is identical with and without the diagnostic; aligned is separate.
    expect(Array.from(aligned.reference!.dist)).toEqual(Array.from(plain.reference!.dist))
    expect(aligned.refStats).toEqual(plain.refStats)
    expect(plain.alignedReference).toBeNull()
    expect(aligned.alignedStats!.mean).toBeLessThan(aligned.refStats!.mean)

    // The frame reports the raw position and raw deviation alongside the shown one.
    const f = createFrameState()
    computeFrame(aligned, CANONICAL_TRACK.corners, 0, null, f)
    expect([f.ux, f.uz]).toEqual([-10, -0.5])
    expect(f.vx).toBeCloseTo(10)
    expect(f.rawDev).toBeCloseTo(plain.reference!.dist[0]!)
    expect(f.dev).toBeCloseTo(0.5)
  })

  it('returns new arrays and leaves its inputs untouched', () => {
    const x = Float64Array.from([1, 2]), z = Float64Array.from([3, 4])
    const out = alignSeries(on({ dx: 1 }), x, z)
    expect(Array.from(x)).toEqual([1, 2])
    expect(Array.from(out.x)).toEqual([2, 3])
  })
})

describe('coordinate observations', () => {
  const c = CANONICAL_TRACK.corners
  it('reports a good fit without suggesting corrections', () => {
    const e = extentOf([0, 36], [1.6, 1.6], [0, 14.7])
    expect(coordinateObservations(e, c, 0.95)[0]).toMatch(/share one frame/)
  })
  it('describes a mirrored / rotated X pattern but does not correct it', () => {
    const e = extentOf([-36, -0.2], [1.6, 1.6], [0, 14.7])
    expect(coordinateObservations(e, c, 0.1).join(' ')).toMatch(/negative/)
  })
  it('spots swapped X/Z spans', () => {
    const e = extentOf([0, 14.7], [1.6, 1.6], [0, 36.5])
    expect(coordinateObservations(e, c, 0.2).join(' ')).toMatch(/90° rotation/)
  })
})
