import { describe, expect, it } from 'vitest'
import { clockToSeconds, formatClock, parseClockCell } from './clock'
import { splitLaps } from './laps'
import { parseQuestCsv, QuestParseError } from './questParser'

const H = 'Time,Distance,Corner,Flashing,Start/Stop,Position.x,Position.y,Position.z,Pitch,Yaw,Roll,Deviation'

describe('clock', () => {
  it('parses HH-mm-ss.fff and rejects other shapes', () => {
    expect(parseClockCell('10-00-01.250')).toBeCloseTo(36001.25)
    expect(parseClockCell(' 10:00:01 ')).toBe(36001)
    expect(parseClockCell('10-61-00.000')).toBeNaN()
    expect(parseClockCell('12.5')).toBeNaN()
    expect(parseClockCell('')).toBeNaN()
  })
  it('unwraps midnight, including across missing cells', () => {
    const t = clockToSeconds(['23-59-59.500', '', '00-00-00.250', '00-00-01.000'])
    expect(t[0]).toBeCloseTo(86399.5)
    expect(t[1]).toBeNaN()
    expect(t[2]).toBeCloseTo(86400.25)
    expect(t[3]).toBeCloseTo(86401)
  })
  it('formats back to wall clock', () => {
    expect(formatClock(86400.25)).toBe('00:00:00.250')
  })
})

describe('parseQuestCsv cleanup', () => {
  it('strips a UTF-8 BOM and trailing Unity commas', () => {
    const s = parseQuestCsv('﻿' + H + ',\n10-00-00.000,1,0,,,0,1.6,0,0,0,0,0.1,\n')
    expect(s.n).toBe(1)
    expect(s.header).toHaveLength(12)
    expect(s.warnings.find((w) => w.code === 'rows.extra-fields')).toBeUndefined()
  })

  it('reports non-empty extra fields and pads short rows', () => {
    const s = parseQuestCsv('Time,Position.x,Position.y,Position.z\n10-00-00.000,0,1,0,99\n10-00-01.000,0,1\n')
    expect(s.warnings.map((w) => w.code)).toContain('rows.extra-fields')
    expect(s.warnings.map((w) => w.code)).toContain('rows.short')
    // The short row lacks Position.z, so it is dropped.
    expect(s.n).toBe(1)
    expect(s.warnings.find((w) => w.code === 'rows.dropped')?.text).toMatch(/missing or non-numeric position/)
  })

  it('reports missing required columns by name', () => {
    expect(() => parseQuestCsv('Time,Position.x,Position.z\n10-00-00.000,0,0\n')).toThrow(QuestParseError)
    expect(() => parseQuestCsv('Time,Position.x,Position.z\n10-00-00.000,0,0\n')).toThrow(/"Position.y"/)
    expect(() => parseQuestCsv('')).toThrow(/empty/)
  })

  it('maps case/punctuation header variants and says so', () => {
    const s = parseQuestCsv('time,position.X,Position.y,Position_z,start/stop\n10-00-00.000,0,1,0,Start\n10-00-01.000,1,1,0,Stop\n')
    expect(s.n).toBe(2)
    const aliases = s.warnings.filter((w) => w.code === 'header.alias')
    expect(aliases.length).toBe(4)
    expect(s.columns['Start/Stop']).toBe(4)
  })

  it('rejects non-finite numbers that the legacy parser would have kept', () => {
    const s = parseQuestCsv('Time,Position.x,Position.y,Position.z\n10-00-00.000,inf,1,0\n10-00-01.000,0,1,0\n')
    expect(s.n).toBe(1)
  })

  it('warns about non-monotonic timestamps', () => {
    const s = parseQuestCsv('Time,Position.x,Position.y,Position.z\n10-00-02.000,0,1,0\n10-00-01.000,0,1,0\n')
    expect(s.stats.nonMonotonic).toBe(1)
    expect(s.warnings.map((w) => w.code)).toContain('time.non-monotonic')
  })

  it('flags SYNTHETIC files by name', () => {
    const s = parseQuestCsv('Time,Position.x,Position.y,Position.z\n10-00-00.000,0,1,0\n', { fileName: 'demo_SYNTHETIC.csv' })
    expect(s.source.synthetic).toBe(true)
  })

  it('detects optional quaternion columns and normalises them', () => {
    const s = parseQuestCsv('Time,Position.x,Position.y,Position.z,HeadRotation.x,HeadRotation.y,HeadRotation.z,HeadRotation.w\n10-00-00.000,0,1,0,0,0,0,2\n')
    expect(s.quaternion?.columns).toEqual(['HeadRotation.x', 'HeadRotation.y', 'HeadRotation.z', 'HeadRotation.w'])
    expect(s.quaternion!.xyzw[3]).toBe(1)
  })
})

describe('lap segmentation', () => {
  const build = (markers: string[]) => {
    const rows = markers.map((m, i) => `10-00-${String(i).padStart(2, '0')}.000,0,1,0,${m}`).join('\n')
    const s = parseQuestCsv(`Time,Position.x,Position.y,Position.z,Start/Stop\n${rows}\n`)
    return splitLaps(s.lapMarker, s.line, true)
  }

  it('closes a lap at a repeated Start (legacy labels)', () => {
    const { laps, warnings } = build(['Start', '', 'Start', '', 'Stop'])
    expect(laps.map((l) => [l.label, l.startIdx, l.stopIdx, l.complete])).toEqual([
      ['Lap 1 (missing Stop)', 0, 1, false],
      ['Lap 2', 2, 4, true],
    ])
    expect(warnings.map((w) => w.code)).toContain('laps.repeated-start')
  })

  it('ignores an unmatched Stop and marks an unterminated lap incomplete', () => {
    const { laps, warnings } = build(['Stop', 'Start', '', ''])
    expect(laps).toHaveLength(1)
    expect(laps[0]).toMatchObject({ label: 'Lap 1 (missing Stop)', startIdx: 1, stopIdx: 3, complete: false, endReason: 'end-of-file' })
    expect(warnings.map((w) => w.code)).toEqual(expect.arrayContaining(['laps.unmatched-stop', 'laps.missing-stop']))
  })

  it('falls back to the whole recording when there are no markers', () => {
    const { laps } = build(['', '', ''])
    expect(laps[0]!.label).toBe('Entire recording (no complete lap markers)')
    const s = parseQuestCsv('Time,Position.x,Position.y,Position.z\n10-00-00.000,0,1,0\n')
    expect(splitLaps(s.lapMarker, s.line, false).laps[0]!.label).toBe('Entire recording (no lap events)')
  })

  it('moves a Stop on a dropped row to the previous valid sample, with a warning', () => {
    const s = parseQuestCsv('Time,Position.x,Position.y,Position.z,Start/Stop\n10-00-00.000,0,1,0,Start\n10-00-01.000,1,1,0,\n10-00-02.000,,1,0,Stop\n10-00-03.000,2,1,0,\n')
    const { laps } = splitLaps(s.lapMarker, s.line, true)
    expect(laps[0]).toMatchObject({ startIdx: 0, stopIdx: 1, complete: true })
    expect(s.warnings.map((w) => w.code)).toContain('laps.marker-on-dropped-row')
  })

  it('reports unrecognised Start/Stop text', () => {
    const s = parseQuestCsv('Time,Position.x,Position.y,Position.z,Start/Stop\n10-00-00.000,0,1,0,Started\n')
    expect(s.warnings.map((w) => w.code)).toContain('laps.unknown-marker')
  })
})
