import { describe, expect, it } from 'vitest'
import { cursorAt, decimateIndices, indexAt, lerpAt, slerp } from './sampling'
import { PlaybackController } from './controller'

describe('time lookup', () => {
  const t = Float64Array.from([0, 0.05, 0.11, 0.5, 0.55])
  it('handles irregular sampling and clamps at the ends', () => {
    expect(indexAt(t, -1)).toBe(0)
    expect(indexAt(t, 0.3)).toBe(2)
    expect(indexAt(t, 9)).toBe(4)
  })
  it('interpolates within a gap and stops at missing data', () => {
    const c = cursorAt(t, 0.305)
    expect(c.i).toBe(2)
    expect(c.f).toBeCloseTo(0.5)
    expect(lerpAt([0, 0, 10, 20, 0], c)).toBeCloseTo(15)
    expect(lerpAt([0, 0, 10, Number.NaN, 0], c)).toBeNaN()
  })
})

describe('quaternion slerp', () => {
  it('normalises inputs and stays unit length', () => {
    const half = Math.SQRT1_2
    const q: [number, number, number, number] = [0, 0, 0, 0]
    slerp([0, 0, 0, 2], 0, [0, half * 3, 0, half * 3], 0, 0.5, q)
    expect(Math.hypot(...q)).toBeCloseTo(1)
    // Halfway between identity and 90° about Y is 45° about Y.
    expect(q[1]).toBeCloseTo(Math.sin(Math.PI / 8))
    expect(q[3]).toBeCloseTo(Math.cos(Math.PI / 8))
  })
  it('takes the short path for antipodal representations', () => {
    const q: [number, number, number, number] = [0, 0, 0, 0]
    slerp([0, 0, 0, 1], 0, [0, 0, 0, -1], 0, 0.5, q)
    expect(Math.abs(q[3])).toBeCloseTo(1)
  })
  it('returns NaN rather than inventing orientation', () => {
    const q: [number, number, number, number] = [0, 0, 0, 0]
    slerp([0, 0, 0, 1], 0, [Number.NaN, 0, 0, 1], 0, 0.5, q)
    expect(q.every(Number.isNaN)).toBe(true)
  })
})

describe('decimation for display', () => {
  it('keeps extremes and gaps', () => {
    const n = 10000
    const t = Float64Array.from({ length: n }, (_, i) => i)
    const v = Float64Array.from({ length: n }, (_, i) => (i === 5000 ? 99 : i === 7000 ? Number.NaN : Math.sin(i)))
    const idx = decimateIndices(t, v, 0, n, 200)
    expect(idx.length).toBeLessThan(900)
    expect(idx).toContain(5000)
    expect(idx).toContain(7000)
  })
})

describe('playback controller', () => {
  it('clamps seeks and notifies listeners synchronously', () => {
    const c = new PlaybackController()
    const seen: number[] = []
    c.subscribeTime((t) => seen.push(t))
    c.load(10)
    c.seek(25)
    c.seek(-3)
    expect(seen).toEqual([0, 10, 0])
  })
  it('advances by wall-clock delta times rate and stops at the end', () => {
    const c = new PlaybackController()
    c.setDriver({ requestFrame() {} })
    c.load(1)
    c.setRate(4)
    c.play()
    c.advance(1000)
    c.advance(1050)
    expect(c.time).toBeCloseTo(0.2)
    c.advance(5000) // long stall is clamped to 0.1 s of wall time
    expect(c.time).toBeCloseTo(0.6)
    c.advance(5100)
    c.advance(5200)
    expect(c.time).toBe(1)
    expect(c.playing).toBe(false)
  })
})
