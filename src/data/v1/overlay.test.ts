import { describe, expect, test } from 'vitest'
import { buildOverlayTimeline, ConfigRegistry, mapAspect, stepAt, stepIntervals, type OverlayEventInput, type OverlaySnapshot } from './overlay'
import type { QcMessage } from '../types'
import { buildV1Session } from './session'
import { csv, file, walkSamples } from './testkit'

const snap = (p: Partial<OverlaySnapshot> = {}): OverlaySnapshot => ({ enabled: -1, active: -1, flashing: -1, config: -1, ...p })
const ev = (t: number, type: string, p: Partial<OverlaySnapshot> = {}): OverlayEventInput => ({ t, type, snap: snap(p), line: Math.round(t * 100) })

describe('aspect mapping', () => {
  test('Tall → Vertical, Wide → Horizontal; raw value preserved in the registry', () => {
    expect(mapAspect('Tall')).toBe('Vertical')
    expect(mapAspect('Wide')).toBe('Horizontal')
    expect(mapAspect('Square')).toBe('Square')
    expect(mapAspect('Panorama')).toBeNull()
    const r = new ConfigRegistry()
    const i = r.index(30, 'Wide', 'Binocular', 'BSOD', 0.5)
    expect(r.configs[i]).toMatchObject({ aspectRaw: 'Wide', orientation: 'Horizontal', label: '30° · Horizontal · Binocular · BSOD', periodS: 0.5 })
    expect(r.index(30, 'Wide', 'Binocular', 'BSOD', 0.5)).toBe(i)
    expect(r.index(Number.NaN, '', '', '', Number.NaN)).toBe(-1)
  })
})

describe('event-based overlay reconstruction', () => {
  const events = [
    ev(0, 'SESSION_STARTED', { enabled: 0, active: 0, flashing: 0 }),
    ev(10, 'OVERLAY_SHOW', { enabled: 1, active: 1, flashing: 1, config: 0 }),
    ev(10.5, 'OVERLAY_VISIBILITY_TOGGLE', { enabled: 1, active: 0, flashing: 1, config: 0 }),
    ev(11, 'OVERLAY_VISIBILITY_TOGGLE', { enabled: 1, active: 1, flashing: 1, config: 0 }),
    ev(11.5, 'OVERLAY_VISIBILITY_TOGGLE', { enabled: 1, active: 0, flashing: 1, config: 0 }),
    ev(12, 'FLASHING_STOPPED', { enabled: 1, active: 1, flashing: 0, config: 0 }),
    ev(14, 'OVERLAY_HIDE', { enabled: 0, active: 0, flashing: 0, config: 0 }),
  ]
  const tl = buildOverlayTimeline(events, null, 0.02, [])

  test('enabled covers SHOW → HIDE exactly', () => {
    expect(tl.source).toBe('events')
    expect(tl.initialFrom).toBe('SESSION_STARTED')
    expect(stepIntervals(tl.enabled, 0, 20, (v) => v === 1)).toEqual([[10, 14]])
  })
  test('GameObject pulses follow the toggle snapshots, and FLASHING_STOPPED sets the final state', () => {
    expect(stepIntervals(tl.active, 0, 20, (v) => v === 1)).toEqual([[10, 10.5], [11, 11.5], [12, 14]])
    expect(stepIntervals(tl.flashing, 0, 20, (v) => v === 1)).toEqual([[10, 12]])
  })
  test('states are discrete steps: never interpolated, applied exactly at the event time', () => {
    expect(stepAt(tl.active, 10.4999999)).toBe(1)
    expect(stepAt(tl.active, 10.5)).toBe(0)
    expect(stepAt(tl.active, 10.75)).toBe(0)
    expect(stepAt(tl.enabled, 9.9999999)).toBe(0)
  })
  test('PHOTON_COMMAND snapshots never change the applied state', () => {
    const t2 = buildOverlayTimeline([ev(0, 'SESSION_STARTED', { enabled: 0, active: 0, flashing: 0 }), ev(5, 'PHOTON_COMMAND', { enabled: 1, active: 1, config: 3 })], null, 0.02, [])
    expect(stepAt(t2.enabled, 6)).toBe(0)
  })
  test('the event type wins over a contradictory snapshot, with a warning', () => {
    const msgs: QcMessage[] = []
    const t3 = buildOverlayTimeline([ev(1, 'OVERLAY_SHOW', { enabled: 0 }), ev(2, 'OVERLAY_HIDE', { enabled: 1 })], null, 0.02, msgs)
    expect(stepAt(t3.enabled, 1.5)).toBe(1)
    expect(stepAt(t3.enabled, 2.5)).toBe(0)
    expect(msgs.map((m) => m.code)).toContain('overlay.snapshot-conflict')
  })
  test('a toggle without a snapshot flips the previous state and is reported', () => {
    const msgs: QcMessage[] = []
    const t4 = buildOverlayTimeline([ev(1, 'OVERLAY_SHOW', { enabled: 1, active: 1 }), ev(2, 'OVERLAY_VISIBILITY_TOGGLE')], null, 0.02, msgs)
    expect(stepAt(t4.active, 2.1)).toBe(0)
    expect(msgs.map((m) => m.code)).toContain('overlay.toggle-no-snapshot')
  })
})

describe('integration with samples', () => {
  const enabledWindow = (i: number) => i >= 50 && i < 100
  const rows = walkSamples(150, { extra: (i) => (enabledWindow(i) ? { overlay_enabled: 'true', overlay_gameobject_active: 'true', overlay_fov: 30, overlay_aspect: 'Tall', overlay_eye: 'Monocular', overlay_screen: 'White' } : {}) })
  const sampleText = csv('samples', rows)

  test('event timeline agrees with sample snapshots → no cross-check mismatches', () => {
    const s = buildV1Session([
      file('samples', sampleText),
      file('events', csv('events', [
        { lap_id: 1, elapsed_s: 0.99, event_type: 'OVERLAY_SHOW', overlay_enabled: 'true', overlay_gameobject_active: 'true', overlay_flashing: 'false', overlay_fov: 30, overlay_aspect: 'Tall', overlay_eye: 'Monocular', overlay_screen: 'White' },
        { lap_id: 1, elapsed_s: 1.99, event_type: 'OVERLAY_HIDE', overlay_enabled: 'false', overlay_gameobject_active: 'false', overlay_flashing: 'false' },
      ])),
    ])
    expect(s.overlay.crossCheck!.mismatches).toEqual({ enabled: 0, active: 0, flashing: 0 })
    expect(s.configs[stepAt(s.overlay.config, 1.5)]!.label).toBe('30° · Vertical · Monocular · White')
  })
  test('a missing HIDE event is caught by the sample cross-check', () => {
    const s = buildV1Session([
      file('samples', sampleText),
      file('events', csv('events', [{ lap_id: 1, elapsed_s: 0.99, event_type: 'OVERLAY_SHOW', overlay_enabled: 'true', overlay_gameobject_active: 'true' }])),
    ])
    expect(s.overlay.crossCheck!.mismatches.enabled).toBeGreaterThan(40)
    expect(s.messages.map((m) => m.code)).toContain('overlay.cross-check')
  })
  test('without events.csv the state comes from sample snapshots, labelled as such', () => {
    const s = buildV1Session([file('samples', sampleText)])
    expect(s.overlay.source).toBe('samples')
    expect(stepIntervals(s.overlay.enabled, 0, 3, (v) => v === 1)).toEqual([[1, 2]])
  })
})
