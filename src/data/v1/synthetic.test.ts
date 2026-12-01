/**
 * End-to-end checks on the deterministic SYNTHETIC four-file session:
 * import → session → lap model → per-frame playback state.
 */
import { beforeAll, describe, expect, test } from 'vitest'
import { generateSyntheticV1 } from '../../demo/syntheticV1'
import { buildV1Session, type V1Session } from './session'
import { file } from './testkit'
import { stepAt } from './overlay'
import { buildV1LapModel } from '../../state/lapModelV1'
import { computeFrame, createFrameState } from '../../components/scene/frame'
import type { LapModel } from '../../state/lapModel'
import { buildV1Overview } from '../../state/lapModel'

let s: V1Session
let lap2: LapModel
let lap3: LapModel

beforeAll(() => {
  const g = generateSyntheticV1()
  s = buildV1Session([file('samples', g.samples), file('events', g.events), file('corners', g.corners), file('colliders', g.colliders, 'centerline_colliders.csv')], { synthetic: true })
  lap2 = buildV1LapModel(s, s.laps.find((l) => l.lapId === 2)!)
  lap3 = buildV1LapModel(s, s.laps.find((l) => l.lapId === 3)!)
})

describe('synthetic session import', () => {
  test('laps: pre-lap, two completed, one aborted', () => {
    expect(s.laps.map((l) => [l.lapId, l.status])).toEqual([
      [0, 'pre-lap'],
      [1, 'completed'],
      [2, 'completed'],
      [3, 'aborted_manual'],
    ])
    expect(s.synthetic).toBe(true)
  })
  test('validation finds exactly the planted problems and no false alarms', () => {
    const codes = new Set(s.messages.filter((m) => m.level !== 'info').map((m) => m.code))
    expect([...codes].sort()).toEqual(['samples.gaps', 'track.moved', 'tracking.lost'])
    expect(s.messages.map((m) => m.code)).toEqual(expect.arrayContaining(['frame.consistent', 'overlay.cross-check-ok']))
  })
  test('sampling is irregular and measured, not assumed', () => {
    expect(s.samples.stats.effectiveHz).toBeGreaterThan(45)
    expect(s.samples.stats.effectiveHz).toBeLessThan(52)
    const dts = new Set<number>()
    for (let i = 1; i < 200; i++) dts.add(Number((s.samples.t[i]! - s.samples.t[i - 1]!).toFixed(3)))
    expect(dts.size).toBeGreaterThan(3)
  })
  test('each lap uses its own runtime geometry; lap 3 track differs', () => {
    expect(lap2.track!.source).toBe('recorded')
    expect(lap2.v1!.geometry!.sides).toEqual([14.7, 36.534, 14.7, 36.534])
    expect(lap3.v1!.geometry!.sides).toEqual([12, 30, 12, 30])
    expect(lap3.v1!.trackMove).not.toBeNull()
  })
  test('pre-lap borrows the next lap snapshot, labelled as borrowed', () => {
    const pre = buildV1LapModel(s, s.laps[0]!)
    expect(pre.track!.borrowedFromLap).toBe(1)
    expect(pre.v1!.geometryFrom).toBe('borrowed')
  })
  test('PHOTON_COMMAND pending settings did not leak into the applied configuration', () => {
    const cmd = s.events.find((e) => e.type === 'PHOTON_COMMAND')!
    expect(stepAt(s.overlay.enabled, cmd.t + 0.01)).toBe(0)
  })
})

describe('lap model', () => {
  test('capsule is the recorded pose; nothing is simulated', () => {
    expect(lap2.simulated).toBeNull()
    expect(lap2.target!.origin).toBe('recorded-v1')
    expect(lap2.v1!.capsule!.covered).toBe(lap2.n)
  })
  test('original timestamps are preserved; lap time is elapsed_s − lap start', () => {
    const v = lap2.v1!
    for (const i of [0, 10, 500, lap2.n - 1]) expect(lap2.t[i]).toBeCloseTo(v.sessionT[i]! - v.t0, 12)
    expect(v.sessionT[0]).toBe(s.samples.t[lap2.i0])
  })
  test('route direction is inferred from the recorded capsule path', () => {
    expect(lap2.v1!.direction).toBe('counter-clockwise')
  })
  test('overlay: two configurations in lap 2, with event-accurate intervals', () => {
    const v = lap2.v1!
    expect(v.overlay.configsInLap.length).toBe(2)
    expect(lap2.overlay.multiple).toBe(true)
    const [a, b] = v.overlay.enabledIntervals[0]!
    expect(a).toBeCloseTo(9, 9)
    expect(b).toBeCloseTo(18, 3)
    expect(v.overlay.activePulses.length).toBeGreaterThan(5)
  })
  test('centerline deviation is computed and differs from route distance', () => {
    const v = lap2.v1!
    expect(v.centerlineDev).not.toBeNull()
    let diff = 0
    for (let i = 0; i < lap2.n; i++) if (Number.isFinite(v.centerlineDev![i]!) && Math.abs(v.centerlineDev![i]! - lap2.reference!.dist[i]!) > 0.1) diff++
    expect(diff).toBeGreaterThan(lap2.n / 4)
  })
  test('untracked samples are excluded from derived metrics', () => {
    const lap1 = buildV1LapModel(s, s.laps.find((l) => l.lapId === 1)!)
    const i = lap1.v1!.tracking.indexOf(1)
    expect(i).toBeGreaterThan(0)
    expect(Number.isNaN(lap1.kinematics.speed[i]!)).toBe(true)
    expect(Number.isNaN(lap1.v1!.headEuler.yaw[i]!)).toBe(true)
  })
  test('session overview shares the elapsed_s time base', () => {
    const o = buildV1Overview(s)
    expect(o.laps.length).toBe(4)
    expect(o.laps[2]!.t0).toBeCloseTo(lap2.sessionT0, 12)
  })
})

describe('playback frame', () => {
  test('interpolates between neighbouring valid samples (lerp + slerp)', () => {
    const f = createFrameState()
    const i = 300
    const tm = (lap2.t[i]! + lap2.t[i + 1]!) / 2
    computeFrame(lap2, null, tm, null, f)
    expect(f.hold).toBe(false)
    expect(f.ux).toBeCloseTo((lap2.x[i]! + lap2.x[i + 1]!) / 2, 9)
    const q = lap2.quaternion!
    const dot = Math.abs(f.quat[0] * q[i * 4]! + f.quat[1] * q[i * 4 + 1]! + f.quat[2] * q[i * 4 + 2]! + f.quat[3] * q[i * 4 + 3]!)
    expect(dot).toBeGreaterThan(0.999)
  })
  test('holds the last sample across a gap instead of interpolating', () => {
    const [a, b] = lap2.gaps.find(([p, q]) => q - p > 0.3)!
    const i = lap2.t.indexOf(a)
    const f = createFrameState()
    computeFrame(lap2, null, (a + b) / 2, null, f)
    expect(f.hold).toBe(true)
    expect(f.ux).toBe(lap2.x[i]!)
  })
  test('overlay state is read at the exact event time, between samples', () => {
    const v = lap2.v1!
    const toggle = v.events.find((e) => e.e.type === 'OVERLAY_VISIBILITY_TOGGLE')!
    const f = createFrameState()
    computeFrame(lap2, null, toggle.lapT - 1e-6, null, f)
    const before = f.active
    computeFrame(lap2, null, toggle.lapT, null, f)
    expect(f.active).not.toBe(before)
    expect(f.enabled).toBe(1)
  })
  test('deviation indicator can target the reconstructed centerline', () => {
    const f = createFrameState()
    computeFrame(lap2, { kind: 'segments', segs: lap2.v1!.centerline!.segs }, 20, null, f)
    expect(f.dev).toBeCloseTo(lap2.v1!.centerlineDev![lap2.t.findIndex((x) => x > 20) - 1]!, 1)
  })
})
