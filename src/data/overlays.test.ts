import { describe, expect, it } from 'vitest'
import { decodeOverlayMarker } from './overlays'
import { splitLaps } from './laps'
import { parseQuestCsv } from './questParser'
import { buildLapModel } from '../state/lapModel'

const csv = (rows: [string, string, string][]) =>
  'Time,Position.x,Position.y,Position.z,Start/Stop,Flashing\n' +
  rows.map(([t, ss, fl], i) => `${t},${i},1.6,0,${ss},${fl}`).join('\n') +
  '\n'

const models = (text: string) => {
  const s = parseQuestCsv(text)
  const { laps } = splitLaps(s.lapMarker, s.line, true)
  return { s, laps, m: laps.map((l) => buildLapModel(s, l, null, null)) }
}

describe('overlay marker grammar', () => {
  it('decodes screen, FOV, orientation, eyes and verb', () => {
    expect(decodeOverlayMarker('BSOD30SquareBinocularStart')).toEqual({
      config: { fov: 30, orientation: 'Square', eyes: 'Binocular', screen: 'BSOD' },
      on: true,
    })
    expect(decodeOverlayMarker('white 70 vertical monocular stop')).toMatchObject({ config: { screen: 'WHITE', orientation: 'Vertical', eyes: 'Monocular' }, on: false })
    expect(decodeOverlayMarker('90HorizontalBinocularStart')?.config.screen).toBe('UNSPECIFIED')
    expect(decodeOverlayMarker('BSOD35SquareBinocularStart')).toBeNull()
    expect(decodeOverlayMarker('Blink')).toBeNull()
  })
})

describe('overlay state over the full CSV', () => {
  it('carries an ON state from lap 1 through the gap into lap 2', () => {
    const { m } = models(
      csv([
        ['10-00-00.000', 'Start', ''],
        ['10-00-01.000', '', 'BSOD30SquareBinocularStart'],
        ['10-00-02.000', 'Stop', ''],
        ['10-00-03.000', '', ''],
        ['10-00-04.000', 'Start', ''],
        ['10-00-05.000', '', 'BSOD30SquareBinocularStop'],
        ['10-00-06.000', 'Stop', ''],
      ]),
    )
    expect(m[0]!.overlay.intervals).toEqual([[1, 2]])
    expect(m[1]!.overlay.intervals).toEqual([[0, 1]])
    expect(m[1]!.overlay.carriedIn?.state).toBe(1)
    expect(m[1]!.overlay.events).toBe(1)
  })

  it('reports unknown state before the first decodable marker', () => {
    const { m } = models(
      csv([
        ['10-00-00.000', 'Start', ''],
        ['10-00-01.000', '', ''],
        ['10-00-02.000', '', 'White90SquareBinocularStart'],
        ['10-00-03.000', 'Stop', ''],
      ]),
    )
    expect(m[0]!.overlay.unknownIntervals).toEqual([[0, 2]])
    expect(m[0]!.overlay.intervals).toEqual([[2, 3]])
    expect(m[0]!.overlay.carriedIn).toBeNull()
  })

  it('flags mixed configurations within one lap', () => {
    const { m } = models(
      csv([
        ['10-00-00.000', 'Start', 'BSOD30SquareBinocularStart'],
        ['10-00-01.000', '', 'BSOD30SquareBinocularStop'],
        ['10-00-02.000', '', 'White70VerticalBinocularStart'],
        ['10-00-04.000', 'Stop', ''],
      ]),
    )
    expect(m[0]!.overlay.multiple).toBe(true)
    expect(m[0]!.overlay.configHistory).toEqual(['30° Square · Binocular · BSOD', '70° Vertical · Binocular · WHITE'])
    // Most active samples belong to the 70° configuration.
    expect(m[0]!.overlay.configuration).toBe('70° Vertical · Binocular · WHITE')
  })

  it('marks state uncertain after an undecodable marker without changing it', () => {
    const { s, m } = models(
      csv([
        ['10-00-00.000', 'Start', 'BSOD30SquareBinocularStart'],
        ['10-00-01.000', '', 'FlickerDebug'],
        ['10-00-02.000', '', ''],
        ['10-00-03.000', '', 'BSOD30SquareBinocularStop'],
        ['10-00-04.000', 'Stop', ''],
      ]),
    )
    expect(s.warnings.map((w) => w.code)).toContain('overlay.undecoded')
    expect(m[0]!.overlay.intervals).toEqual([[0, 3]])
    expect(m[0]!.overlay.uncertainIntervals).toEqual([[1, 3]])
    expect(m[0]!.overlay.undecodedEvents).toBe(1)
  })

  it('applies an event on a dropped row from the next valid sample', () => {
    const s = parseQuestCsv(
      'Time,Position.x,Position.y,Position.z,Start/Stop,Flashing\n' +
        '10-00-00.000,0,1,0,Start,\n' +
        '10-00-01.000,,1,0,,BSOD30SquareBinocularStart\n' +
        '10-00-02.000,1,1,0,,\n' +
        '10-00-03.000,2,1,0,Stop,\n',
    )
    expect(Array.from(s.overlay.state)).toEqual([-1, 1, 1])
    expect(s.overlay.events[0]).toMatchObject({ sampleIndex: 1, onDroppedRow: true, line: 3 })
    expect(s.warnings.map((w) => w.code)).toContain('overlay.on-dropped-row')
  })

  it('never reports flash pulses: intervals come only from manager Start/Stop', () => {
    const { m } = models(
      csv([
        ['10-00-00.000', 'Start', 'BSOD80HorizontalBinocularStart'],
        ['10-00-00.050', '', ''],
        ['10-00-00.100', '', ''],
        ['10-00-01.000', 'Stop', 'BSOD80HorizontalBinocularStop'],
      ]),
    )
    expect(m[0]!.overlay.intervals).toEqual([[0, 1]])
  })
})
