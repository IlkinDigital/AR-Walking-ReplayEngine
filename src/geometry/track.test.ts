import { describe, expect, it } from 'vitest'
import { CANONICAL_TRACK, closestReference, cornerFrameWarnings, describeTrack, nearestOnTrack, parseCornersText, trackFromJson, trackToJson, TrackError, travelLoop } from './track'
import { constantSpeedCapsule, LEGACY_START_OFFSET } from './simulatedCapsule'

const RECT = '0,0\n0,24\n8,24\n8,0'

describe('corner validation (legacy parse_corners rules)', () => {
  it('accepts ; separators and blank lines', () => {
    expect(parseCornersText('0;0\n\n0;24\n8;24\n8;0')).toEqual([[0, 0], [0, 24], [8, 24], [8, 0]])
  })
  it('returns null for empty input', () => {
    expect(parseCornersText('   ')).toBeNull()
  })
  it.each([
    ['0,0\n0,24\n8,24', /four/],
    ['1,1\n0,24\n8,24\n8,0', /Corner0 should be/],
    ['0,0\n0,24\n8,0\n8,24', /without crossing/],
    ['0,0\n0,0\n8,24\n8,0', /zero length/],
    ['0,0,1\n0,24\n8,24\n8,0', /exactly x,z/],
    ['0,a\n0,24\n8,24\n8,0', /not a pair/],
  ])('rejects %j', (text, msg) => {
    expect(() => parseCornersText(text)).toThrow(msg)
    expect(() => parseCornersText(text)).toThrow(TrackError)
  })
  it('describes shape for sanity checks', () => {
    const d = describeTrack(parseCornersText(RECT)!)
    expect(d.sides).toEqual([24, 8, 24, 8])
    expect(d.maxAngleError).toBeCloseTo(0)
    expect(d.perimeter).toBe(64)
  })
})

describe('horizontal deviation geometry', () => {
  const c = parseCornersText(RECT)!
  it('is zero on the line, positive outside and negative inside', () => {
    const r = closestReference([0, 2, -1.5, 4, 9], [12, 12, 12, 30, -1], c)
    expect(Array.from(r.dist)).toEqual([0, 2, 1.5, 6, Math.SQRT2].map((v) => expect.closeTo(v, 9)))
    expect(Array.from(r.signed)).toEqual([0, -2, 1.5, 6, Math.SQRT2].map((v) => expect.closeTo(v, 9)))
    expect([r.nearestX[3], r.nearestZ[3]]).toEqual([4, 24])
    expect([r.nearestX[4], r.nearestZ[4]]).toEqual([8, 0])
  })
  it('measures to segments, not infinite lines', () => {
    const r = closestReference([0], [30], c)
    expect(r.dist[0]).toBeCloseTo(6)
  })
  it('single-point helper agrees with the vector version', () => {
    const out = nearestOnTrack(c, 3, 23, { x: 0, z: 0, d: 0 })
    const r = closestReference([3], [23], c)
    expect(out.d).toBeCloseTo(r.dist[0]!)
    expect([out.x, out.z]).toEqual([r.nearestX[0], r.nearestZ[0]])
  })
})

describe('travel direction', () => {
  it('visits the LabChase corners counter-clockwise: Corner0 → Corner3 → Corner2 → Corner1', () => {
    expect(travelLoop(CANONICAL_TRACK.corners).map((p) => p.index)).toEqual([0, 3, 2, 1])
    expect(describeTrack(CANONICAL_TRACK.corners).winding).toBe('clockwise') // the listing order
  })
  it('keeps the listed order when corners are already listed counter-clockwise', () => {
    expect(travelLoop(parseCornersText('0,0\n10,0\n10,5\n0,5')!).map((p) => p.index)).toEqual([0, 1, 2, 3])
    expect(travelLoop(CANONICAL_TRACK.corners, 'clockwise').map((p) => p.index)).toEqual([0, 1, 2, 3])
  })
})

describe('track JSON', () => {
  it('round-trips the canonical track and recognises it', () => {
    const back = trackFromJson(trackToJson(CANONICAL_TRACK))
    expect(back.source).toBe('canonical')
    expect(back.corners).toEqual(CANONICAL_TRACK.corners)
  })
  it('treats any other corners as a custom override', () => {
    expect(trackFromJson('[[0,0],[0,24],[8,24],[8,0]]').source).toBe('custom')
  })
  it('rejects old demo-track files and malformed input with a clear message', () => {
    expect(() => trackFromJson('{"source":"demo","corners":[[0,0],[0,24],[8,24],[8,0]]}')).toThrow(/no longer used/)
    expect(() => trackFromJson('{')).toThrow(/not valid JSON/)
    expect(() => trackFromJson('{"corners": 3}')).toThrow(/corners/)
  })
  it('flags corners that use Unity world X values', () => {
    expect(cornerFrameWarnings(parseCornersText('0,0\n0,14.7\n32.67,14.7\n32.67,0')!)[0]).toMatch(/world coordinates/)
    expect(cornerFrameWarnings(CANONICAL_TRACK.corners)).toEqual([])
  })
  it('rejects Unity world coordinates outright because Corner0 is not at the origin', () => {
    expect(() => parseCornersText('-3.864,0\n-3.864,14.7\n32.67,14.7\n32.67,0')).toThrow(/Corner0 should be/)
  })
})

describe('illustrative constant-speed capsule', () => {
  const c = parseCornersText(RECT)!
  it("reproduces the legacy (corner-order, here clockwise) path when asked", () => {
    const t = Float64Array.from([0, 10, 20, 40])
    const p = constantSpeedCapsule(t, c, LEGACY_START_OFFSET, 'clockwise')
    expect([p[0], p[1], p[2]]).toEqual([0, 0, LEGACY_START_OFFSET])
    expect(p[9]).toBeCloseTo(0)
    expect(p[11]).toBeCloseTo(LEGACY_START_OFFSET)
    // 10 s of 40 s = 16 of 64 units: still on P0 -> P1.
    expect(p[5]).toBeCloseTo(LEGACY_START_OFFSET + 16)
  })
  it('goes counter-clockwise by default, the experiment direction', () => {
    // RECT is listed clockwise; the start (0, 2.4384) is on P0→P1, so CCW heads back through P0 to P3.
    const p = constantSpeedCapsule(Float64Array.from([0, 1, 64]), c)
    expect([p[3], p[5]]).toEqual([0, expect.closeTo(LEGACY_START_OFFSET - 1, 9)])
    expect([p[6], p[8]]).toEqual([expect.closeTo(0, 9), expect.closeTo(LEGACY_START_OFFSET, 9)])
  })
  it('refuses a square track, like legacy', () => {
    expect(() => constantSpeedCapsule(Float64Array.from([0, 1]), parseCornersText('0,0\n0,8\n8,8\n8,0')!)).toThrow(/unequal/)
  })
})
