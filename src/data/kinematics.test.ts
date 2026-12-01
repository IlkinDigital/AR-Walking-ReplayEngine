import { describe, expect, it } from 'vitest'
import { computeKinematics, gapFreeSegments } from './kinematics'
import { parseQuestCsv } from './questParser'
import { splitLaps } from './laps'
import { buildLapModel } from '../state/lapModel'
import { CANONICAL_TRACK } from '../geometry/track'
import { NO_ALIGNMENT } from '../geometry/coordinates'

/** Quest-like timestamps: ~19 Hz with ±6 ms jitter, deterministic. */
function jitteredTimes(n: number, seed = 1) {
  let a = seed
  const rnd = () => ((a = (a * 16807) % 2147483647) / 2147483647)
  const t = new Float64Array(n)
  for (let i = 1; i < n; i++) t[i] = t[i - 1]! + 1 / 19 + (rnd() - 0.5) * 0.012
  return { t, rnd }
}

const interior = (v: Float64Array, skip = 10) => Array.from(v.subarray(skip, v.length - skip))

describe('derived speed and acceleration', () => {
  it('recovers a constant walking speed with zero acceleration from irregular samples', () => {
    const { t } = jitteredTimes(200)
    const x = t.map((s) => 1.2 * s * 0.6)
    const z = t.map((s) => 1.2 * s * 0.8)
    const k = computeKinematics(t, x, z)
    for (const v of k.speed) expect(v).toBeCloseTo(1.2, 9)
    for (const a of interior(k.accel)) expect(a).toBeCloseTo(0, 9)
  })

  // The local quadratic fit makes this exact even though jitter fills windows unevenly.
  it('recovers a constant acceleration', () => {
    const { t } = jitteredTimes(200)
    const x = t.map((s) => 0.2 * s + 0.5 * 0.8 * s * s)
    const k = computeKinematics(t, x, new Float64Array(200))
    interior(k.speed).forEach((v, j) => expect(v).toBeCloseTo(0.2 + 0.8 * t[j + 10]!, 6))
    for (const a of interior(k.accel)) expect(a).toBeCloseTo(0.8, 6)
  })

  it('reports speed, not velocity, on a curve: constant on a circle', () => {
    const { t } = jitteredTimes(300)
    const w = 1.5 / 4 // 1.5 m/s on a 4 m radius
    const k = computeKinematics(t, t.map((s) => 4 * Math.cos(w * s)), t.map((s) => 4 * Math.sin(w * s)))
    for (const v of interior(k.speed)) expect(v).toBeCloseTo(1.5, 2)
    for (const a of interior(k.accel, 20)) expect(Math.abs(a)).toBeLessThan(0.01)
  })

  it('ignores vertical motion (head bob)', () => {
    const { t } = jitteredTimes(100)
    const k = computeKinematics(t, new Float64Array(100), new Float64Array(100))
    expect(Math.max(...k.speed)).toBe(0)
  })

  it('stays close to the truth under millimetre tracking noise', () => {
    const { t, rnd } = jitteredTimes(400, 7)
    const x = t.map((s) => 1.4 * s + (rnd() - 0.5) * 0.01)
    const k = computeKinematics(t, x, t.map(() => (rnd() - 0.5) * 0.01))
    const mean = interior(k.speed).reduce((a, b) => a + b, 0) / (400 - 20)
    expect(mean).toBeCloseTo(1.4, 1)
    for (const v of interior(k.speed)) expect(Math.abs(v - 1.4)).toBeLessThan(0.15)
  })

  it('never differentiates across a sample gap', () => {
    // Standing still, a 2 s gap, then standing still 5 m away: no phantom speed.
    const t = Float64Array.from([...Array.from({ length: 20 }, (_, i) => i / 19), ...Array.from({ length: 20 }, (_, i) => 3 + i / 19)])
    const x = Float64Array.from(t, (s) => (s < 2 ? 0 : 5))
    const k = computeKinematics(t, x, new Float64Array(40), { gapThresholdS: 0.5 })
    expect(gapFreeSegments(t, 0.5)).toEqual([[0, 20], [20, 40]])
    for (const v of k.speed) expect(v).toBeCloseTo(0, 9)
  })

  it('returns NaN rather than guessing when a segment has too few samples', () => {
    const t = Float64Array.from([0, 0.05, 2, 2.05, 2.1, 2.15, 2.2])
    const k = computeKinematics(t, t, new Float64Array(7), { gapThresholdS: 0.5 })
    expect(Number.isNaN(k.speed[0]!)).toBe(true)
    expect(k.speed[4]).toBeCloseTo(1, 9)
  })

  it('is part of the lap model, from raw positions, unchanged by diagnostic alignment', () => {
    const rows = ['Time,Position.x,Position.y,Position.z,Start/Stop']
    for (let i = 0; i < 60; i++) rows.push(`10-00-${String(Math.floor(i / 20)).padStart(2, '0')}.${String(Math.round(((i % 20) / 20) * 1000)).padStart(3, '0')},${(i * 0.05).toFixed(3)},1.6,0,${i === 0 ? 'Start' : i === 59 ? 'Stop' : ''}`)
    const s = parseQuestCsv(rows.join('\n'))
    const lap = splitLaps(s.lapMarker, s.line, true).laps[0]!
    const plain = buildLapModel(s, lap, CANONICAL_TRACK, null)
    const aligned = buildLapModel(s, lap, CANONICAL_TRACK, null, { ...NO_ALIGNMENT, enabled: true, yawDeg: 73, dx: 4 })
    expect(plain.speedStats.mean).toBeCloseTo(1.0, 6)
    expect(Array.from(aligned.kinematics.speed)).toEqual(Array.from(plain.kinematics.speed))
  })
})
