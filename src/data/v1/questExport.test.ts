/**
 * Import of sessions shaped exactly like the Quest recorder's output
 * (LabChase/Assets/Scripts/ReplayRecorder.cs): the four files, its header
 * order, C# "R" numbers, per-lap sample_index, a lap_id 0 SESSION_STARTED.
 * Also the failure modes, each with its own error code and message.
 */
import { describe, expect, it } from 'vitest'
import { questReplica, QUEST_HEADERS } from './questReplica'
import { detectCsv, expandInputs, planImport, sessionFromPlan, type TextFile } from '../import/detect'
import { toInput } from '../import/browser'
import { buildV1Session } from './session'
import { readTable, V1ImportError } from './table'
import { generateSyntheticSession } from '../../demo/synthetic'
import { parseQuestCsv } from '../questParser'

const SID = 'LabChase_2026-12-01_02-25-21_UTC_164f118d'
const NAMES = { samples: 'samples.csv', events: 'events.csv', corners: 'corners.csv', colliders: 'centerline_colliders.csv' } as const

function folder(g: { samples: string; events: string; corners: string; colliders: string }, map: (s: string) => string = (s) => s): TextFile[] {
  return (Object.keys(NAMES) as (keyof typeof NAMES)[]).map((k) => {
    const text = map(g[k])
    return { path: `LabChaseReplay/${SID}/${NAMES[k]}`, size: text.length, text }
  })
}

function importFolder(files: TextFile[]) {
  const plan = planImport(files)
  if (plan.kind !== 'v1') throw new Error(`expected a v1 plan, got ${plan.kind}: ${'message' in plan ? plan.message : ''}`)
  return sessionFromPlan(plan)
}

function importError(fn: () => unknown): V1ImportError {
  try {
    fn()
  } catch (e) {
    if (e instanceof V1ImportError) return e
    throw e
  }
  throw new Error('expected a V1ImportError')
}

const small = () => questReplica({ samples: 2000 })

describe('Quest recorder export (labchase_replay_v1)', () => {
  it('imports the four files of one session: laps 1-4, lap_id 0 session event, all rows kept', () => {
    const g = questReplica()
    expect(g.samples.split('\n')[0]!.split(',')).toHaveLength(69)
    expect(g.events.split('\n')[0]!.split(',')).toHaveLength(17)
    expect(g.corners.split('\n')[0]!.split(',')).toHaveLength(26)
    expect(g.colliders.split('\n')[0]!.split(',')).toHaveLength(25)
    expect(g.samples.length).toBeGreaterThan(9_000_000)

    const s = importFolder(folder(g))
    expect(s.sessionId).toBe(SID)
    expect(s.laps.map((l) => l.lapId)).toEqual([1, 2, 3, 4])
    expect(s.laps.map((l) => l.status)).toEqual(['completed', 'completed', 'aborted_manual', 'completed'])
    expect(s.files.map((f) => [f.fileName, f.status, f.rows])).toEqual([
      ['samples.csv', 'loaded', 15_272],
      ['events.csv', 'loaded', s.events.length],
      ['corners.csv', 'loaded', 16],
      ['centerline_colliders.csv', 'loaded', 16],
    ])
    expect(s.samples.n).toBe(15_272)
    // sample_index restarts at 0 every lap; nothing may be dropped as a duplicate.
    const codes = s.messages.map((m) => m.code)
    expect(codes).not.toContain('samples.duplicate')
    expect(codes).not.toContain('session.mismatch')
    expect(codes).not.toContain('file.rejected')
    expect(s.events.find((e) => e.type === 'SESSION_STARTED')!.lapId).toBe(0)
    expect(s.geometry.size).toBe(4)
    for (const id of [1, 2, 3, 4]) expect(s.geometry.get(id)!.corners).toHaveLength(4)
    expect(s.diagnostics.map((d) => [d.file, d.header.length, d.sessionIds])).toEqual([
      ['samples.csv', 69, [SID]],
      ['events.csv', 17, [SID]],
      ['corners.csv', 26, [SID]],
      ['centerline_colliders.csv', 25, [SID]],
    ])
  })

  it('parses a samples.csv larger than 10 MB completely', () => {
    const g = questReplica({ samples: 18_000 })
    expect(g.samples.length).toBeGreaterThan(10_000_000)
    const t0 = performance.now()
    const s = importFolder(folder(g))
    expect(s.samples.n).toBe(18_000)
    expect(s.laps.map((l) => l.lapId)).toEqual([1, 2, 3, 4])
    expect(performance.now() - t0).toBeLessThan(10_000)
  })

  it('detects every file as labchase_replay_v1 from its header, with the shared session id', () => {
    const g = small()
    expect(detectCsv(g.samples)).toEqual({ format: 'v1', kind: 'samples', sessionId: SID })
    expect(detectCsv(g.events)).toEqual({ format: 'v1', kind: 'events', sessionId: SID })
    expect(detectCsv(g.corners)).toEqual({ format: 'v1', kind: 'corners', sessionId: SID })
    expect(detectCsv(g.colliders)).toEqual({ format: 'v1', kind: 'colliders', sessionId: SID })
  })

  it('reads C# scientific notation and empty cells as numbers / unavailable', () => {
    const g = small()
    expect(g.samples).toMatch(/E-0\d/)
    const s = importFolder(folder(g))
    expect(s.messages.map((m) => m.code)).not.toContain('cells.invalid')
    // First sample of each lap: sample_dt_s and measured speed are empty (NaN), never 0.
    const first = s.laps[1]!.startIdx
    expect(s.samples.sampleDt[first]).toBeNaN()
  })

  it.each([
    ['CRLF', (t: string) => t.replace(/\n/g, '\r\n')],
    ['UTF-8 BOM + CRLF', (t: string) => '﻿' + t.replace(/\n/g, '\r\n')],
    ['CR only', (t: string) => t.replace(/\n/g, '\r')],
    ['CRLF header, LF rows', (t: string) => t.replace('\n', '\r\n')],
    ['every cell quoted', (t: string) => t.split('\n').map((l) => (l ? l.split(',').map((c) => `"${c}"`).join(',') : l)).join('\n')],
  ])('imports with %s', (_name, map) => {
    const g = small()
    const s = importFolder(folder(g, map))
    expect(s.sessionId).toBe(SID)
    expect(s.laps.map((l) => l.lapId)).toEqual([1, 2, 3, 4])
    expect(s.samples.n).toBe(2000)
  })

  it('decodes a UTF-16 file with BOM', async () => {
    const g = small()
    const enc = (t: string) => {
      const b = new Uint8Array(2 + t.length * 2)
      b[0] = 0xff
      b[1] = 0xfe
      for (let i = 0; i < t.length; i++) {
        b[2 + i * 2] = t.charCodeAt(i) & 0xff
        b[3 + i * 2] = t.charCodeAt(i) >> 8
      }
      return b
    }
    const { files } = await expandInputs([{ path: 'samples.csv', size: 0, bytes: enc(g.samples) }])
    expect(detectCsv(files[0]!.text)).toMatchObject({ format: 'v1', kind: 'samples', sessionId: SID })
  })
})

describe('import errors say what is actually wrong', () => {
  it('a genuinely missing session_id column is a missing-header error naming the column', () => {
    const g = small()
    const noSid = g.samples
      .split('\n')
      .map((l) => l.split(',').filter((_, i) => i !== 1).join(','))
      .join('\n')
    const e = importError(() => readTable(noSid, 'samples', 'samples.csv', []))
    expect(e.code).toBe('missing-header')
    expect(e.message).toMatch(/missing required column "session_id"/)
    expect(e.message).toMatch(/Its header has 68 columns/)
  })

  it('a session_id column with only empty values is reported as such', () => {
    const g = small()
    const empty = g.samples.split(SID).join('')
    const e = importError(() => readTable(empty, 'samples', 'samples.csv', []))
    expect(e.code).toBe('missing-session-id')
    expect(e.message).toBe('samples.csv has a session_id column, but it is empty in all 2,000 data rows.')
  })

  it('a header-only samples.csv is "no data rows", not "no session_id"', () => {
    const text = QUEST_HEADERS.samples + '\n'
    const e = importError(() => importFolder([{ path: 'samples.csv', size: text.length, text }]))
    expect(e.code).toBe('no-data-rows')
    expect(e.message).toMatch(/^samples\.csv has a header but no data rows/)
    expect(e.message).not.toMatch(/no session_id/)
    expect(e.diagnostics[0]).toMatchObject({ file: 'samples.csv', dataRows: 0 })
    expect(e.diagnostics[0]!.header).toHaveLength(69)
  })

  it('a header-only samples.csv beside complete companions still reports the samples problem', () => {
    const g = small()
    const files = folder(g)
    files[0] = { ...files[0]!, text: QUEST_HEADERS.samples + '\n', size: QUEST_HEADERS.samples.length + 1 }
    const plan = planImport(files)
    expect(plan.kind).toBe('v1')
    expect(plan.notes ?? []).toEqual([])
    const e = importError(() => sessionFromPlan(plan as Extract<typeof plan, { kind: 'v1' }>))
    expect(e.code).toBe('no-data-rows')
  })

  it('a single partially written data line is reported as incomplete', () => {
    const line = small().samples.split('\n')[1]!
    const text = QUEST_HEADERS.samples + '\n' + line.slice(0, 120)
    const e = importError(() => readTable(text, 'samples', 'samples.csv', []))
    expect(e.code).toBe('no-data-rows')
    expect(e.message).toMatch(/only data line is incomplete/)
  })

  it('an empty file', () => {
    expect(importError(() => readTable('', 'samples', 'samples.csv', [])).code).toBe('empty-file')
    const plan = planImport([{ path: 'samples.csv', size: 0, text: '' }])
    expect(plan).toMatchObject({ kind: 'error', code: 'invalid-schema' })
    expect((plan.notes ?? []).join(' ')).toMatch(/samples\.csv: it is empty/)
  })

  it('an unterminated quote in the middle of the file is a CSV parse error with its line', () => {
    const lines = small().samples.split('\n')
    lines[5] = lines[5]!.replace(',tracked,', ',"tracked,')
    const e = importError(() => readTable(lines.join('\n'), 'samples', 'samples.csv', []))
    expect(e.code).toBe('csv-parse')
    expect(e.message).toMatch(/line 6/)
  })

  it('a wrong schema value is an invalid-schema error', () => {
    const g = small()
    const other = g.samples.split('labchase_replay_v1').join('labchase_replay_v2')
    expect(detectCsv(other)).toEqual({ format: 'unknown', reason: 'its schema is "labchase_replay_v2", not labchase_replay_v1' })
    const e = importError(() => readTable(other, 'samples', 'samples.csv', []))
    expect(e.code).toBe('invalid-schema')
  })

  it('companions from another session are not used, and say why', () => {
    const g = small()
    const other = questReplica({ samples: 50, sessionId: 'LabChase_2026-12-02_09-00-00_UTC_deadbeef' })
    const files = folder(g)
    files[2] = { path: 'other/corners.csv', size: other.corners.length, text: other.corners }
    const plan = planImport(files)
    expect((plan.notes ?? []).join(' ')).toMatch(/Ignored other\/corners\.csv: it belongs to session LabChase_2026-12-02_09-00-00_UTC_deadbeef/)
    const s = sessionFromPlan(plan as Extract<typeof plan, { kind: 'v1' }>)
    expect(s.files.find((f) => f.kind === 'corners')!.status).toBe('missing')

    // Handed directly to the builder, the mismatch is rejected (never relabelled).
    const direct = buildV1Session([
      { kind: 'samples', fileName: 'samples.csv', text: g.samples, byteSize: g.samples.length },
      { kind: 'corners', fileName: 'corners.csv', text: other.corners, byteSize: other.corners.length },
    ])
    expect(direct.files.find((f) => f.kind === 'corners')).toMatchObject({ status: 'rejected' })
    expect(direct.messages.find((m) => m.code === 'session.mismatch')!.text).toMatch(/does not match samples\.csv/)
  })

  it('missing companion files are listed', () => {
    const g = small()
    const s = importFolder(folder(g).filter((f) => !/corners\.csv$|colliders\.csv$/.test(f.path)))
    expect(s.messages.find((m) => m.code === 'import.missing-companions')!.text).toMatch(/^Not provided: corners\.csv, centerline_colliders\.csv/)
    const none = importFolder(folder(g).filter((f) => f.path.endsWith('samples.csv')))
    expect(none.messages[0]!.code).toBe('import.samples-only')
  })

  it('no samples.csv among the files', () => {
    const plan = planImport(folder(small()).filter((f) => !f.path.endsWith('samples.csv')))
    expect(plan).toMatchObject({ kind: 'error', code: 'missing-companion' })
  })

  it('a file the browser cannot read, or reads only partly, is reported by name', async () => {
    const failing = { name: 'samples.csv', size: 11_700_000, arrayBuffer: () => Promise.reject(Object.assign(new Error('The requested file could not be read'), { name: 'NotReadableError' })) }
    const a = await toInput(failing)
    expect(a.readError).toEqual({ code: 'read-failed', message: 'NotReadableError: The requested file could not be read' })
    await expect(expandInputs([a])).rejects.toMatchObject({ code: 'read-failed', message: 'samples.csv could not be read: NotReadableError: The requested file could not be read' })

    const short = { name: 'samples.csv', size: 11_700_000, arrayBuffer: () => Promise.resolve(new ArrayBuffer(1000)) }
    const b = await toInput(short)
    expect(b.readError?.code).toBe('incomplete-read')
    await expect(expandInputs([b])).rejects.toMatchObject({ code: 'incomplete-read' })
  })
})

describe('legacy single-CSV import is unchanged', () => {
  it('opens the legacy Quest CSV identically with LF, CRLF and a BOM', () => {
    const { questCsv } = generateSyntheticSession()
    const crlf = '﻿' + questCsv.replace(/\n/g, '\r\n')
    for (const text of [questCsv, crlf]) expect(planImport([{ path: 'demo.csv', size: text.length, text }]).kind).toBe('legacy')
    const a = parseQuestCsv(questCsv)
    const b = parseQuestCsv(crlf)
    expect(b.n).toBe(a.n)
    expect(Array.from(b.position.x.slice(0, 50))).toEqual(Array.from(a.position.x.slice(0, 50)))
  })
})
