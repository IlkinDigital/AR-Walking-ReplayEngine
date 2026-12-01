/**
 * Ports of every data/geometry assertion in legacy/test_core.py, using the
 * identical inline fixtures. Plotly-specific assertions (frame counts, trace
 * types) have no equivalent in the new viewer and are not ported.
 */
import { describe, expect, it } from 'vitest'
import { splitLaps } from './laps'
import { parseQuestCsv } from './questParser'
import { alignTargetCsv } from './targets'
import { buildLapModel } from '../state/lapModel'
import { closestReference, parseCornersText } from '../geometry/track'
import { constantSpeedCapsule } from '../geometry/simulatedCapsule'

const raw1 =
  'Time,Position.x,Position.y,Position.z,Start/Stop\n' +
  '23-59-59.900,0,1,0,Start,\n' +
  'Time,Position.x,Position.y,Position.z,Start/Stop\n' +
  '00-00-00.100,1,1,0,,\n' +
  '00-00-00.300,2,1,0,Stop,\n'

const raw2 =
  'Time,Position.x,Position.y,Position.z,Start/Stop,Flashing\n' +
  '10-00-00.000,0,1,0,,BSOD70SquareBinocularStart\n' +
  '10-00-01.000,0,1,1,Start,\n' +
  '10-00-02.000,1,1,1,,\n' +
  '10-00-03.000,1,1,0,Stop,\n' +
  '10-00-04.000,0,1,0,,BSOD70SquareBinocularStop\n'

const lapsOf = (s: ReturnType<typeof parseQuestCsv>) => splitLaps(s.lapMarker, s.line, s.columns['Start/Stop'] !== undefined)

describe('legacy test_core.py parity', () => {
  it('drops repeated headers, trims trailing commas and unwraps midnight', () => {
    const s = parseQuestCsv(raw1)
    expect(s.n).toBe(3)
    expect(Number(s.elapsedS[2]!.toFixed(3))).toBe(0.4)
    const { laps } = lapsOf(s)
    expect(laps).toHaveLength(1)
    expect(laps[0]!.complete).toBe(true)
    expect(s.warnings.some((w) => w.code === 'rows.repeated-header')).toBe(true)
  })

  it('carries overlay state across lap boundaries even with no event in the lap', () => {
    const s = parseQuestCsv(raw2)
    const { laps } = lapsOf(s)
    const m = buildLapModel(s, laps[0]!, null, null)
    expect(m.overlay.configuration).toBe('70° Square · Binocular · BSOD')
    expect(m.overlay.intervals).toEqual([[0, 2]])
    expect(m.overlay.events).toBe(0)
    expect(m.overlay.carriedIn?.state).toBe(1)
    expect(m.overlay.carriedIn?.event.raw).toBe('BSOD70SquareBinocularStart')
  })

  it('parses corners and measures horizontal distance to the nearest segment', () => {
    const corners = parseCornersText('0,0\n0,24\n8,24\n8,0')!
    expect(corners).toHaveLength(4)
    const r = closestReference([0, 2, 8], [12, 12, 24], corners)
    expect(Array.from(r.dist)).toEqual([0, 2, 0].map((v) => expect.closeTo(v, 6)))
    expect(r.nearestX).toHaveLength(3)
  })

  it('simulated capsule returns to its start and stays finite', () => {
    const s = parseQuestCsv(raw2)
    const m = buildLapModel(s, lapsOf(s).laps[0]!, null, null)
    const target = constantSpeedCapsule(m.t, parseCornersText('0,0\n0,24\n8,24\n8,0')!)
    const last = target.length - 3
    expect(target[0]).toBeCloseTo(target[last]!)
    expect(target[2]).toBeCloseTo(target[last + 2]!)
    expect(Array.from(target).every(Number.isFinite)).toBe(true)
  })

  it('aligns a separate target file on the same clock by interpolation', () => {
    const s = parseQuestCsv(raw2)
    const targetRaw = 'Time,Target.x,Target.y,Target.z\n10-00-00.000,0,1,0\n10-00-02.000,2,1,2\n10-00-04.000,4,1,4\n'
    const t = alignTargetCsv(targetRaw, s)
    expect([t.series.x[2], t.series.y[2], t.series.z[2]]).toEqual([2, 1, 2])
    expect([t.series.x[1], t.series.y[1], t.series.z[1]]).toEqual([1, 1, 1])
  })
})
