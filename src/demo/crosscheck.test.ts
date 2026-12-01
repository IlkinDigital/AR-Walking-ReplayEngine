/**
 * Cross-check against the legacy Python implementation. The reference JSON was
 * produced by legacy/crosscheck.py (pandas/numpy) from fixtures/demo_SYNTHETIC.csv
 * with the canonical corners 0,0 / 0,14.7 / 36.534,14.7 / 36.534,0.
 * Both files are generated, SYNTHETIC data; see README for how to regenerate.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { generateSyntheticSession } from './synthetic'
import { parseQuestCsv } from '../data/questParser'
import { splitLaps } from '../data/laps'
import { buildLapModel } from '../state/lapModel'
import { CANONICAL_TRACK } from '../geometry/track'

interface LegacyLap {
  label: string
  start_idx: number
  stop_idx: number
  complete: boolean
  duration: number
  configuration: string
  multiple: boolean
  config_history: string[]
  active_s: number
  intervals: [number, number][]
  events: number
  dev_mean: number
  dev_max: number
  dev_sample: number[]
}
const legacy = JSON.parse(readFileSync(new URL('../../fixtures/legacy_crosscheck_SYNTHETIC.json', import.meta.url), 'utf8')) as {
  n: number
  elapsed_last: number
  laps: LegacyLap[]
}
const fixtureCsv = readFileSync(new URL('../../fixtures/demo_SYNTHETIC.csv', import.meta.url), 'utf8')

describe('synthetic generator', () => {
  it('is deterministic and identical to the committed fixture', () => {
    expect(generateSyntheticSession().questCsv).toBe(fixtureCsv)
  })
})

describe('parity with legacy Python on the synthetic recording', () => {
  const s = parseQuestCsv(fixtureCsv, { fileName: 'demo_SYNTHETIC.csv' })
  const { laps } = splitLaps(s.lapMarker, s.line, true)
  const track = CANONICAL_TRACK

  it('keeps the same samples and timeline', () => {
    expect(s.source.synthetic).toBe(true)
    expect(s.n).toBe(legacy.n)
    expect(s.elapsedS[s.n - 1]).toBeCloseTo(legacy.elapsed_last, 6)
  })

  it('walks the synthetic laps counter-clockwise, like the capsule in the experiment', () => {
    const lap = laps[0]!
    let area = 0
    for (let i = lap.startIdx; i < lap.stopIdx; i++) area += s.position.x[i]! * s.position.z[i + 1]! - s.position.x[i + 1]! * s.position.z[i]!
    expect(area / 2).toBeGreaterThan(400)
  })

  it('segments the same laps', () => {
    expect(laps.map((l) => [l.label, l.startIdx, l.stopIdx, l.complete])).toEqual(
      legacy.laps.map((l) => [l.label, l.start_idx, l.stop_idx, l.complete]),
    )
  })

  it.each(legacy.laps.map((l, i) => [l.label, i] as const))('%s: same overlay summary and deviation', (_, i) => {
    const want = legacy.laps[i]!
    const m = buildLapModel(s, laps[i]!, track, null)
    expect(m.duration).toBeCloseTo(want.duration, 6)
    expect(m.overlay.configuration).toBe(want.configuration)
    expect(m.overlay.multiple).toBe(want.multiple)
    expect(m.overlay.configHistory).toEqual(want.config_history)
    expect(m.overlay.activeS).toBeCloseTo(want.active_s, 6)
    expect(m.overlay.intervals.length).toBe(want.intervals.length)
    m.overlay.intervals.forEach(([a, b], k) => {
      expect(a).toBeCloseTo(want.intervals[k]![0], 6)
      expect(b).toBeCloseTo(want.intervals[k]![1], 6)
    })
    expect(m.overlay.events).toBe(want.events)
    expect(m.refStats!.mean).toBeCloseTo(want.dev_mean, 9)
    expect(m.refStats!.max).toBeCloseTo(want.dev_max, 9)
    const step = Math.max(1, Math.floor(m.n / 25))
    want.dev_sample.forEach((v, k) => expect(m.reference!.dist[k * step]).toBeCloseTo(v, 9))
  })
})
