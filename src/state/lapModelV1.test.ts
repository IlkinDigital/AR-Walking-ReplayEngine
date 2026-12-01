import { describe, expect, test } from 'vitest'
import { buildV1Session } from '../data/v1/session'
import { csv, file, walkSamples } from '../data/v1/testkit'
import { buildV1LapModel, LAP_TAIL_S } from './lapModelV1'

/**
 * The recorder keeps writing samples after LAP_ENDED (lap_running false) until
 * the next BeginLap, and SESSION_ENDED can come minutes later. A lap's view
 * stops LAP_TAIL_S after its LAP_ENDED; the session keeps every sample.
 */
describe('lap view window', () => {
  // 20 s of samples for lap 1; the lap ends at 5 s; the session ends at 200 s.
  const rows = walkSamples(1001, { extra: (i) => ({ lap_running: i * 0.02 <= 5 ? 'true' : 'false' }) })
  const ev = [
    { lap_id: 1, elapsed_s: 0, event_type: 'LAP_STARTED' },
    { lap_id: 1, elapsed_s: 5, event_type: 'LAP_ENDED', event_value: 'completed' },
    { lap_id: 1, elapsed_s: 200, event_type: 'SESSION_ENDED' },
  ]
  const s = buildV1Session([file('samples', csv('samples', rows)), file('events', csv('events', ev))])
  const lap = s.laps.find((l) => l.lapId === 1)!
  const m = buildV1LapModel(s, lap)

  test('ends one second after LAP_ENDED, not at the next event', () => {
    expect(LAP_TAIL_S).toBe(1)
    expect(lap.t1).toBe(200)
    expect(m.duration).toBeCloseTo(6, 9)
    expect(m.t[m.n - 1]!).toBeLessThanOrEqual(6 + 1e-9)
    expect(m.n).toBe(301)
  })

  test('events after the window are left out of the lap view', () => {
    expect(m.v1!.events.map((e) => e.e.type)).toEqual(['LAP_STARTED', 'LAP_ENDED'])
  })

  test('the recorded session is unchanged', () => {
    expect(s.samples.n).toBe(1001)
    expect(lap.stopIdx - lap.startIdx + 1).toBe(1001)
  })

  test('a lap without LAP_ENDED keeps its whole segment', () => {
    const s2 = buildV1Session([file('samples', csv('samples', rows)), file('events', csv('events', [ev[0]!]))])
    const m2 = buildV1LapModel(s2, s2.laps.find((l) => l.lapId === 1)!)
    expect(m2.n).toBe(1001)
    expect(m2.duration).toBeCloseTo(20, 6)
  })
})
