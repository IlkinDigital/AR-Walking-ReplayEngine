import { describe, expect, test } from 'vitest'
import { crc32, deflateRawSync } from 'node:zlib'
import { buildV1Session } from './session'
import { csv, file, rectCorners, walkSamples } from './testkit'
import { detectCsv, expandInputs, planImport, sessionFromPlan, type InputFile, type TextFile } from '../import/detect'
import { listZip } from '../import/zip'
import { V1ImportError } from './table'

const codes = (s: { messages: { code: string }[] }) => s.messages.map((m) => m.code)
const tf = (path: string, text: string): TextFile => ({ path, size: text.length, text })

/** Minimal ZIP writer for tests: entry 0 stored, the rest deflated. */
function zip(entries: [string, string][]): Uint8Array {
  const enc = new TextEncoder()
  const locals: Uint8Array[] = []
  const centrals: Uint8Array[] = []
  let offset = 0
  entries.forEach(([name, text], k) => {
    const data = enc.encode(text)
    const method = k === 0 ? 0 : 8
    const body = method === 0 ? data : new Uint8Array(deflateRawSync(data))
    const crc = crc32(data)
    const nameB = enc.encode(name)
    const loc = new DataView(new ArrayBuffer(30))
    loc.setUint32(0, 0x04034b50, true); loc.setUint16(4, 20, true); loc.setUint16(8, method, true)
    loc.setUint32(14, crc, true); loc.setUint32(18, body.length, true); loc.setUint32(22, data.length, true); loc.setUint16(26, nameB.length, true)
    const cen = new DataView(new ArrayBuffer(46))
    cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(10, method, true)
    cen.setUint32(16, crc, true); cen.setUint32(20, body.length, true); cen.setUint32(24, data.length, true); cen.setUint16(28, nameB.length, true); cen.setUint32(42, offset, true)
    locals.push(new Uint8Array(loc.buffer), nameB, body)
    centrals.push(new Uint8Array(cen.buffer), nameB)
    offset += 30 + nameB.length + body.length
  })
  const cdSize = centrals.reduce((a, b) => a + b.length, 0)
  const eocd = new DataView(new ArrayBuffer(22))
  eocd.setUint32(0, 0x06054b50, true); eocd.setUint16(8, entries.length, true); eocd.setUint16(10, entries.length, true)
  eocd.setUint32(12, cdSize, true); eocd.setUint32(16, offset, true)
  const parts = [...locals, ...centrals, new Uint8Array(eocd.buffer)]
  const out = new Uint8Array(parts.reduce((a, b) => a + b.length, 0))
  let p = 0
  for (const part of parts) {
    out.set(part, p)
    p += part.length
  }
  return out
}

const samples = csv('samples', walkSamples(60))
const events = csv('events', [
  { lap_id: 1, elapsed_s: 0, event_type: 'LAP_STARTED' },
  { lap_id: 1, elapsed_s: 1.18, event_type: 'LAP_ENDED', event_value: 'completed' },
])
const corners = csv('corners', rectCorners(1, 36.534, 14.7))
const colliders = csv('colliders', [
  { lap_id: 1, elapsed_s: 0, segment_index: 0, name: 'Lane', collider_type: 'BoxCollider', enabled: 'true', position_corner0_x: 10, position_corner0_y: 0, position_corner0_z: 0.6, rotation_corner0_qx: 0, rotation_corner0_qy: 0.7071068, rotation_corner0_qz: 0, rotation_corner0_qw: 0.7071068, world_lossy_scale_x: 1, world_lossy_scale_y: 1, world_lossy_scale_z: 1, box_center_x: 0, box_center_y: 1, box_center_z: 0, box_size_x: 1.2, box_size_y: 2, box_size_z: 20 },
])

describe('schema detection', () => {
  test('identifies each v1 file from its header, not its name', () => {
    expect(detectCsv(samples)).toEqual({ format: 'v1', kind: 'samples', sessionId: 'S1' })
    expect(detectCsv(events)).toMatchObject({ format: 'v1', kind: 'events' })
    expect(detectCsv(corners)).toMatchObject({ format: 'v1', kind: 'corners' })
    expect(detectCsv(colliders)).toMatchObject({ format: 'v1', kind: 'colliders' })
  })
  test('identifies legacy files and rejects other schemas', () => {
    expect(detectCsv('Time,Distance,Corner,Flashing,Start/Stop,Position.x,Position.y,Position.z,Pitch,Yaw,Roll,Deviation\n12-00-00.000,1,,,,1,2,3,,,,\n').format).toBe('legacy-quest')
    expect(detectCsv('Time,Target.x,Target.y,Target.z\n').format).toBe('legacy-capsule')
    expect(detectCsv(samples.replaceAll('labchase_replay_v1', 'labchase_replay_v2')).format).toBe('unknown')
  })
})

describe('import planning and session association', () => {
  test('four files with misleading names are matched by header', () => {
    const plan = planImport([tf('a.csv', corners), tf('b.csv', samples), tf('c.csv', colliders), tf('d.csv', events)])
    expect(plan.kind).toBe('v1')
    if (plan.kind !== 'v1') return
    expect(plan.inputs.map((i) => i.kind).sort()).toEqual(['colliders', 'corners', 'events', 'samples'])
  })
  test('a file from another session is ignored with a note', () => {
    const otherEvents = csv('events', [{ lap_id: 1, elapsed_s: 0, event_type: 'LAP_STARTED' }], { session: 'S2' })
    const plan = planImport([tf('samples.csv', samples), tf('events.csv', otherEvents)])
    expect(plan.kind).toBe('v1')
    if (plan.kind !== 'v1') return
    expect(plan.inputs.map((i) => i.kind)).toEqual(['samples'])
    expect(plan.notes.join(' ')).toMatch(/belongs to session S2/)
  })
  test('two sessions at once is an error, and so is a missing samples.csv', () => {
    expect(planImport([tf('a/samples.csv', samples), tf('b/samples.csv', csv('samples', walkSamples(5), { session: 'S2' }))]).kind).toBe('error')
    const p = planImport([tf('events.csv', events)])
    expect(p.kind).toBe('error')
    if (p.kind === 'error') expect(p.message).toMatch(/no samples\.csv/)
  })
  test('a legacy CSV is routed to the legacy parser', () => {
    const plan = planImport([tf('old.csv', 'Time,Position.x,Position.y,Position.z\n12-00-00.000,1,1.6,0\n')])
    expect(plan.kind).toBe('legacy')
  })
  test('samples.csv alone loads with explicit reduced-functionality warnings', () => {
    const plan = planImport([tf('samples.csv', samples)])
    expect(plan.kind).toBe('v1')
    if (plan.kind !== 'v1') return
    const s = sessionFromPlan(plan)
    expect(codes(s)).toEqual(expect.arrayContaining(['import.samples-only', 'overlay.from-samples', 'corners.none', 'colliders.none', 'laps.no-events']))
    expect(s.overlay.source).toBe('samples')
    expect(s.files.filter((f) => f.status === 'missing').map((f) => f.kind).sort()).toEqual(['colliders', 'corners', 'events'])
  })
  test('a mismatched session_id inside a supplied file is rejected, not merged', () => {
    const s = buildV1Session([file('samples', samples), file('events', csv('events', [{ lap_id: 1, elapsed_s: 0, event_type: 'LAP_STARTED' }], { session: 'OTHER' }))])
    expect(s.files.find((f) => f.kind === 'events')!.status).toBe('rejected')
    expect(codes(s)).toContain('session.mismatch')
  })
})

describe('ZIP and folder inputs', () => {
  test('reads stored and deflated entries from a session ZIP, skipping archive debris', async () => {
    const bytes = zip([
      ['LabChaseReplay/S1/samples.csv', samples],
      ['LabChaseReplay/S1/events.csv', events],
      ['LabChaseReplay/S1/corners.csv', corners],
      ['__MACOSX/LabChaseReplay/S1/._samples.csv', 'junk'],
    ])
    expect(listZip(bytes).map((e) => e.method)).toEqual([0, 8, 8, 8])
    const input: InputFile = { path: 'session.zip', size: bytes.length, bytes }
    const { files, notes } = await expandInputs([input])
    expect(files.map((f) => f.path.split('/').pop())).toEqual(['samples.csv', 'events.csv', 'corners.csv'])
    expect(notes[0]).toMatch(/Read 3 files/)
    const plan = planImport(files)
    expect(plan.kind).toBe('v1')
    if (plan.kind === 'v1') expect(sessionFromPlan(plan).has.corners).toBe(true)
  })
  test('folder uploads keep their relative paths and label the session', () => {
    const enc = new TextEncoder()
    const plan = planImport([tf('LabChaseReplay/P07/samples.csv', samples), tf('LabChaseReplay/P07/events.csv', events)])
    expect(plan.kind === 'v1' && plan.label).toBe('P07 · S1')
    void enc
  })
})

describe('header and cell validation', () => {
  test('a missing required column is fatal; a missing expected column is a warning', () => {
    expect(() => buildV1Session([file('samples', csv('samples', walkSamples(5), { drop: ['head_corner0_x'] }))])).toThrow(V1ImportError)
    const s = buildV1Session([file('samples', csv('samples', walkSamples(5), { drop: ['capsule_measured_speed_mps', 'utc_iso'] }))])
    expect(codes(s)).toContain('header.missing-expected')
  })
  test('empty numeric cells are unavailable (NaN), never zero; booleans are tri-state', () => {
    const rows = walkSamples(5, { extra: (i) => (i === 2 ? { head_capsule_distance_m: '', overlay_enabled: '' } : {}) })
    const s = buildV1Session([file('samples', csv('samples', rows))])
    expect(Number.isNaN(s.samples.distance[2]!)).toBe(true)
    expect(s.samples.distance[1]).toBe(2.1)
    expect(s.samples.overlay.enabled[2]).toBe(-1)
    expect(s.samples.overlay.enabled[1]).toBe(0)
  })
  test('non-finite and non-numeric cells are reported and treated as unavailable', () => {
    const rows = walkSamples(5, { extra: (i) => (i === 3 ? { capsule_measured_speed_mps: 'NaN', head_capsule_distance_m: 'Infinity' } : {}) })
    const s = buildV1Session([file('samples', csv('samples', rows))])
    expect(codes(s)).toContain('cells.invalid')
    expect(Number.isNaN(s.samples.distance[3]!)).toBe(true)
  })
  test('rows declaring another schema are an error', () => {
    const text = csv('samples', walkSamples(4)).replace(/\nlabchase_replay_v1,/, '\nlabchase_replay_v0,')
    expect(codes(buildV1Session([file('samples', text)]))).toContain('schema.mismatch')
  })
  test('a partially written final line is dropped (interrupted recording)', () => {
    const text = csv('samples', walkSamples(10)) + 'labchase_replay_v1,S1,1,10,0.2'
    const s = buildV1Session([file('samples', text)])
    expect(s.samples.n).toBe(10)
    expect(codes(s)).toContain('rows.truncated-final')
  })
  test('samples.csv mixing session ids is rejected', () => {
    const rows = walkSamples(4)
    const text = csv('samples', rows.slice(0, 2)) + csv('samples', rows.slice(2), { session: 'S9' }).split('\n').slice(1).join('\n')
    expect(() => buildV1Session([file('samples', text)])).toThrow(/mixes sessions/)
  })
})

describe('data integrity', () => {
  test('duplicate sample_index rows are removed; duplicate timestamps are kept and reported', () => {
    const rows = walkSamples(6)
    rows.splice(3, 0, { ...rows[2]! })
    rows[5] = { ...rows[5]!, elapsed_s: rows[4]!.elapsed_s }
    const s = buildV1Session([file('samples', csv('samples', rows))])
    expect(s.samples.n).toBe(6)
    expect(codes(s)).toEqual(expect.arrayContaining(['samples.duplicate', 'samples.duplicate-time']))
  })
  test('out-of-order rows are ordered by elapsed_s and original timestamps are kept', () => {
    const rows = walkSamples(8)
    ;[rows[3], rows[4]] = [rows[4]!, rows[3]!]
    const s = buildV1Session([file('samples', csv('samples', rows))])
    expect(codes(s)).toContain('time.non-monotonic')
    expect(Array.from(s.samples.t)).toEqual(walkSamples(8).map((r) => r.elapsed_s))
  })
  test('irregular sampling is measured from real timestamps; gaps are detected', () => {
    const s = buildV1Session([file('samples', csv('samples', walkSamples(100, { dt: (i) => (i === 50 ? 0.6 : i % 2 ? 0.014 : 0.028) })))])
    expect(s.samples.stats.medianDtS).toBeGreaterThan(0.013)
    expect(s.samples.stats.gaps).toBe(1)
    close(s.samples.stats.maxGapS, 0.6)
    expect(codes(s)).toContain('samples.gaps')
  })
  test('quaternions far from unit length are reported and normalised', () => {
    const s = buildV1Session([file('samples', csv('samples', walkSamples(5, { extra: () => ({ head_corner0_qw: 1.2 }) })))])
    expect(codes(s)).toContain('quat.unnormalized')
    expect(s.samples.head.q[3]).toBeCloseTo(1, 12)
  })
  test('tracking loss is identified', () => {
    const s = buildV1Session([file('samples', csv('samples', walkSamples(10, { extra: (i) => (i >= 4 && i < 7 ? { tracking_state: 'not_tracked' } : {}) })))])
    expect(Array.from(s.samples.tracking)).toEqual([0, 0, 0, 0, 1, 1, 1, 0, 0, 0])
    expect(codes(s)).toContain('tracking.lost')
  })
  test('lap ids that go backwards are an error', () => {
    const s = buildV1Session([file('samples', csv('samples', walkSamples(9, { lapId: (i) => (i < 3 ? 1 : i < 6 ? 2 : 1) })))])
    expect(codes(s)).toContain('laps.id-decreases')
    expect(s.laps.map((l) => l.label)).toEqual(['Lap 1', 'Lap 2', 'Lap 1 (part 2)'])
  })
  test('events are checked against the lap at their time', () => {
    const s = buildV1Session([
      file('samples', csv('samples', walkSamples(20, { lapId: (i) => (i < 10 ? 1 : 2) }))),
      file('events', csv('events', [
        { lap_id: 1, elapsed_s: 0, event_type: 'LAP_STARTED' },
        { lap_id: 1, elapsed_s: 0.3, event_type: 'OVERLAY_SHOW', overlay_enabled: 'true' },
        { lap_id: 2, elapsed_s: 0.2, event_type: 'PHOTON_COMMAND' },
      ])),
    ])
    expect(codes(s)).toContain('events.lap-mismatch')
  })
  test('the world frame is cross-checked against Corner0 pose × local', () => {
    const ok = buildV1Session([file('samples', csv('samples', walkSamples(5)))])
    expect(codes(ok)).toContain('frame.consistent')
    const bad = buildV1Session([file('samples', csv('samples', walkSamples(5, { extra: () => ({ head_world_x: 50 }) })))])
    expect(codes(bad)).toContain('frame.inconsistent')
  })
  test('completed and aborted laps are distinguished; a missing LAP_ENDED is flagged', () => {
    const s = buildV1Session([
      file('samples', csv('samples', walkSamples(30, { lapId: (i) => (i < 10 ? 1 : i < 20 ? 2 : 3) }))),
      file('events', csv('events', [
        { lap_id: 1, elapsed_s: 0, event_type: 'LAP_STARTED' },
        { lap_id: 1, elapsed_s: 0.18, event_type: 'LAP_ENDED', event_value: 'completed' },
        { lap_id: 2, elapsed_s: 0.2, event_type: 'LAP_STARTED' },
        { lap_id: 2, elapsed_s: 0.38, event_type: 'LAP_ENDED', event_value: 'aborted_restart' },
        { lap_id: 3, elapsed_s: 0.4, event_type: 'LAP_STARTED' },
      ])),
    ])
    expect(s.laps.map((l) => l.status)).toEqual(['completed', 'aborted_restart', 'no-end-event'])
    expect(codes(s)).toEqual(expect.arrayContaining(['laps.no-end', 'events.no-session-end']))
  })
  test('every started lap needs four corners, or its geometry is flagged', () => {
    const s = buildV1Session([
      file('samples', csv('samples', walkSamples(20, { lapId: (i) => (i < 10 ? 1 : 2) }))),
      file('corners', csv('corners', [...rectCorners(1, 10, 5), ...rectCorners(2, 10, 5).slice(0, 3)])),
    ])
    expect(s.geometry.get(1)!.complete).toBe(true)
    expect(s.geometry.get(2)!.complete).toBe(false)
    expect(s.messages.find((m) => m.code === 'corners.issue')!.text).toMatch(/3 of 4/)
  })
})

function close(a: number, b: number, eps = 1e-9) {
  expect(Math.abs(a - b)).toBeLessThan(eps)
}
