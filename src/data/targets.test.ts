import { describe, expect, it } from 'vitest'
import { parseQuestCsv } from './questParser'
import { alignTargetCsv, interpNoExtrapolate, targetFromSession, TargetParseError } from './targets'
import { splitLaps } from './laps'
import { buildLapModel } from '../state/lapModel'
import { CANONICAL_TRACK } from '../geometry/track'

const quest = (times: string[]) =>
  parseQuestCsv('Time,Position.x,Position.y,Position.z,Start/Stop\n' + times.map((t, i) => `${t},${i},1.6,0,${i === 0 ? 'Start' : i === times.length - 1 ? 'Stop' : ''}`).join('\n') + '\n')

describe('recorded capsule alignment', () => {
  it('never extrapolates outside the recorded coverage', () => {
    const s = quest(['10-00-00.000', '10-00-01.000', '10-00-02.000', '10-00-03.000'])
    const t = alignTargetCsv('Time,Target.x,Target.y,Target.z\n10-00-00.500,0,0,0\n10-00-02.500,2,0,2\n', s)
    expect(Array.from(t.series.x)).toEqual([NaN, 0.5, 1.5, NaN])
    expect(t.warnings.map((w) => w.code)).toContain('target.partial')
  })

  it('shifts a whole day when the target file is on the other side of midnight', () => {
    const s = quest(['23-59-59.000', '00-00-00.000', '00-00-01.000'])
    const t = alignTargetCsv('Time,Capsule.x,Capsule.y,Capsule.z\n23-59-59.000,0,0,0\n00-00-01.000,2,0,2\n', s)
    expect(Array.from(t.series.x)).toEqual([0, 1, 2])
    expect(t.label).toMatch(/Capsule/)
  })

  it('rejects files that do not overlap or lack columns', () => {
    const s = quest(['10-00-00.000', '10-00-01.000'])
    expect(() => alignTargetCsv('Time,Target.x,Target.y,Target.z\n11-00-00.000,0,0,0\n11-00-01.000,0,0,0\n', s)).toThrow(/do not overlap/)
    expect(() => alignTargetCsv('Time,X,Y,Z\n10-00-00.000,0,0,0\n', s)).toThrow(TargetParseError)
  })

  it('uses recorded columns inside the Quest CSV when present', () => {
    const s = parseQuestCsv('Time,Position.x,Position.y,Position.z,Target.x,Target.y,Target.z\n10-00-00.000,0,1,0,3,0,4\n')
    const t = targetFromSession(s)
    expect(t?.origin).toBe('recorded-inline')
    expect(t?.series.z[0]).toBe(4)
  })

  it('keeps recorded and simulated targets separate in the lap model', () => {
    const s = quest(['10-00-00.000', '10-00-01.000', '10-00-02.000'])
    const track = CANONICAL_TRACK
    const lap = splitLaps(s.lapMarker, s.line, true).laps[0]!
    const noTarget = buildLapModel(s, lap, track, null)
    expect(noTarget.target).toBeNull()
    expect(noTarget.simulated).not.toBeNull()
    const recorded = alignTargetCsv('Time,Target.x,Target.y,Target.z\n10-00-00.000,0,0,0\n10-00-02.000,2,0,2\n', s)
    const m = buildLapModel(s, lap, track, recorded)
    expect(m.target?.origin).toBe('recorded-file')
    expect(m.target?.covered).toBe(3)
  })

  it('interpolates exactly at sample boundaries', () => {
    const t = Float64Array.from([0, 1, 2])
    const y = Float64Array.from([0, 10, 30])
    expect(interpNoExtrapolate(t, y, 2)).toBe(30)
    expect(interpNoExtrapolate(t, y, 1.5)).toBe(20)
    expect(interpNoExtrapolate(t, y, 2.0001)).toBeNaN()
  })
})
