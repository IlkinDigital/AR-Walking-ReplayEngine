/**
 * Schema detection and session grouping for any set of imported files.
 * Files are identified by their HEADER, never by file name, and v1 files are
 * associated by the session_id in their first data row.
 */
import { buildV1Session, type V1FileInput, type V1Session } from '../v1/session'
import { FILE_NAMES, SCHEMA_V1, SIGNATURE, type FileKind } from '../v1/schema'
import { V1ImportError, type ImportErrorCode } from '../v1/table'
import { headRecords } from '../csv'
import { isJunkPath, isZip, listZip, ZipError } from './zip'

export interface InputFile {
  /** Path including folders when known (folder upload, ZIP), else the file name. */
  path: string
  /** Size the file system reported. */
  size: number
  bytes: Uint8Array
  /** Set when the browser could not read the file, or read fewer bytes than `size`. */
  readError?: { code: 'read-failed' | 'incomplete-read'; message: string }
}

/** UTF-8 (BOM stripped) unless a UTF-16 BOM says otherwise. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  return new TextDecoder('utf-8').decode(bytes)
}

export type Detected =
  | { format: 'v1'; kind: FileKind; sessionId: string }
  | { format: 'legacy-quest' }
  | { format: 'legacy-capsule' }
  | { format: 'unknown'; reason: string }

const key = (h: string) => h.toLowerCase().replace(/[\s_.\-/]+/g, '')

/**
 * Classify one CSV by its header, and read schema + session_id from its first
 * data row. Both lines are parsed as CSV (quoted names and cells, BOM, any
 * line ending), not split on commas.
 */
export function detectCsv(text: string): Detected {
  const [headRow, firstRow] = headRecords(text, 2)
  if (!headRow) return { format: 'unknown', reason: text.length ? 'it contains only blank lines' : 'it is empty (0 bytes)' }
  const cols = headRow.map((c) => c.trim())
  const set = new Set(cols)
  if (set.has('schema') || cols[0] === SCHEMA_V1) {
    if (cols[0] === SCHEMA_V1) return { format: 'unknown', reason: `its first line is a ${SCHEMA_V1} data row, not a header` }
    const kinds = (Object.keys(SIGNATURE) as FileKind[]).filter((k) => SIGNATURE[k].every((c) => set.has(c)))
    if (kinds.length !== 1) return { format: 'unknown', reason: `it has a schema column but its header matches no ${SCHEMA_V1} file type (needs e.g. ${Object.values(SIGNATURE).map((sig) => sig.join(' + ')).join(' | ')})` }
    const cell = (name: string) => {
      const i = cols.indexOf(name)
      return i >= 0 ? (firstRow?.[i] ?? '').trim() : ''
    }
    const schema = cell('schema')
    if (firstRow && schema !== SCHEMA_V1) return { format: 'unknown', reason: `its schema is "${schema}", not ${SCHEMA_V1}` }
    // An empty sessionId means "no data row to read it from": reported precisely when the file is parsed.
    return { format: 'v1', kind: kinds[0]!, sessionId: cell('session_id') }
  }
  const keys = new Set(cols.map(key))
  if (keys.has('time') && keys.has('positionx')) return { format: 'legacy-quest' }
  if (keys.has('time') && ['target', 'capsule', 'robot'].some((p) => keys.has(`${p}x`))) return { format: 'legacy-capsule' }
  return { format: 'unknown', reason: `its header (${cols.slice(0, 4).join(', ')}${cols.length > 4 ? ', …' : ''}) matches neither the ${SCHEMA_V1} files nor the legacy Quest CSV` }
}

export interface TextFile {
  path: string
  size: number
  text: string
}

/** Expand ZIP archives; keep CSVs (and JSON for track overrides). */
export async function expandInputs(files: InputFile[]): Promise<{ files: TextFile[]; notes: string[] }> {
  const out: TextFile[] = []
  const notes: string[] = []
  for (const f of files) {
    if (isJunkPath(f.path)) continue
    if (f.readError) {
      throw new V1ImportError(`${baseName(f.path)} could not be read: ${f.readError.message}`, f.readError.code)
    }
    if (isZip(f.bytes) || /\.zip$/i.test(f.path)) {
      let entries: ReturnType<typeof listZip>
      try {
        entries = listZip(f.bytes)
      } catch (e) {
        throw new V1ImportError(`${baseName(f.path)} could not be opened: ${(e as Error).message}`, e instanceof ZipError && /truncated/i.test((e as Error).message) ? 'incomplete-read' : 'read-failed')
      }
      let used = 0
      for (const e of entries) {
        if (isJunkPath(e.path) || !/\.(csv|json)$/i.test(e.path)) continue
        let bytes: Uint8Array
        try {
          bytes = await e.read()
        } catch (err) {
          throw new V1ImportError(`${baseName(e.path)} in ${baseName(f.path)} could not be extracted: ${(err as Error).message}`, 'read-failed')
        }
        if (bytes.length !== e.size) {
          throw new V1ImportError(`${baseName(e.path)} in ${baseName(f.path)} is incomplete: extracted ${bytes.length.toLocaleString()} of ${e.size.toLocaleString()} bytes. Re-create the archive.`, 'incomplete-read')
        }
        out.push({ path: `${f.path}/${e.path}`, size: e.size, text: decodeText(bytes) })
        used++
      }
      notes.push(`Read ${used} file${used === 1 ? '' : 's'} from ${baseName(f.path)}.`)
      continue
    }
    if (!/\.(csv|json|txt)$/i.test(f.path) && !looksLikeText(f.bytes)) {
      notes.push(`Skipped ${baseName(f.path)}: not a CSV, JSON or ZIP file.`)
      continue
    }
    out.push({ path: f.path, size: f.bytes.length, text: decodeText(f.bytes) })
  }
  return { files: out, notes }
}

const looksLikeText = (b: Uint8Array) => !b.subarray(0, 512).includes(0)
export const baseName = (p: string) => p.split('/').filter(Boolean).pop() ?? p
const folderOf = (p: string) => {
  const parts = p.split('/').filter(Boolean)
  return parts.length > 1 ? parts[parts.length - 2]! : ''
}

export type ImportPlan =
  | { kind: 'v1'; inputs: V1FileInput[]; sessionId: string; label: string; notes: string[] }
  | { kind: 'legacy'; quest: TextFile; capsule: TextFile | null; notes: string[] }
  | { kind: 'track-json'; file: TextFile; notes?: undefined }
  | { kind: 'error'; code: ImportErrorCode; message: string; notes: string[] }

/** Decide what a set of files is and which of them belong together. */
export function planImport(files: TextFile[], extraNotes: string[] = []): ImportPlan {
  const notes = [...extraNotes]
  const csvs = files.filter((f) => !/\.json$/i.test(f.path))
  const jsons = files.filter((f) => /\.json$/i.test(f.path))
  if (!csvs.length && jsons.length === 1) return { kind: 'track-json', file: jsons[0]! }
  if (jsons.length) notes.push(`Ignored ${jsons.map((j) => baseName(j.path)).join(', ')} (JSON track files are imported on their own).`)

  const v1: { file: TextFile; kind: FileKind; sessionId: string }[] = []
  const legacyQuest: TextFile[] = []
  const legacyCapsule: TextFile[] = []
  for (const f of csvs) {
    const d = detectCsv(f.text)
    if (d.format === 'v1') v1.push({ file: f, kind: d.kind, sessionId: d.sessionId })
    else if (d.format === 'legacy-quest') legacyQuest.push(f)
    else if (d.format === 'legacy-capsule') legacyCapsule.push(f)
    else notes.push(`Ignored ${baseName(f.path)}: ${d.reason}.`)
  }

  if (v1.length) {
    if (legacyQuest.length || legacyCapsule.length) notes.push(`Ignored legacy CSV file(s) ${[...legacyQuest, ...legacyCapsule].map((f) => baseName(f.path)).join(', ')} that were mixed into a ${SCHEMA_V1} import.`)
    const samples = v1.filter((x) => x.kind === 'samples')
    const sessions = [...new Set(samples.map((s) => s.sessionId))]
    if (!samples.length) {
      return { kind: 'error', code: 'missing-companion', message: `Found ${v1.map((x) => FILE_NAMES[x.kind]).join(', ')} but no samples.csv. samples.csv is required to replay a session.`, notes }
    }
    if (sessions.length > 1) return { kind: 'error', code: 'session-mismatch', message: `The upload contains ${sessions.length} sessions (${sessions.join(', ')}). Import one session at a time.`, notes }
    const sessionId = sessions[0]!
    if (samples.length > 1) return { kind: 'error', code: 'duplicate-file', message: `More than one samples.csv for session ${sessionId || '(unknown)'}.`, notes }
    if (!sessionId) {
      // samples.csv has no first data row to read session_id from. Parsing it
      // gives the precise reason (no data rows, empty session_id, …); companions
      // are not matched against a session id that does not exist.
      const s = samples[0]!.file
      return { kind: 'v1', inputs: [{ kind: 'samples', fileName: baseName(s.path), text: s.text, byteSize: s.size }], sessionId: '', label: baseName(s.path), notes }
    }
    const chosen: V1FileInput[] = []
    for (const kind of ['samples', 'events', 'corners', 'colliders'] as FileKind[]) {
      const same = v1.filter((x) => x.kind === kind && x.sessionId === sessionId)
      const other = v1.filter((x) => x.kind === kind && x.sessionId !== sessionId)
      for (const o of other) notes.push(`Ignored ${o.file.path}: it belongs to session ${o.sessionId || '(none)'}, not ${sessionId}.`)
      if (same.length > 1) return { kind: 'error', code: 'duplicate-file', message: `More than one ${FILE_NAMES[kind]} for session ${sessionId}: ${same.map((s) => s.file.path).join(', ')}.`, notes }
      if (same[0]) chosen.push({ kind, fileName: baseName(same[0].file.path), text: same[0].file.text, byteSize: same[0].file.size })
    }
    const folder = folderOf(samples[0]!.file.path)
    return { kind: 'v1', inputs: chosen, sessionId, label: folder && folder !== sessionId && !/\.zip$/i.test(folder) ? `${folder} · ${sessionId}` : sessionId, notes }
  }

  if (legacyQuest.length > 1) return { kind: 'error', code: 'duplicate-file', message: `More than one legacy Quest CSV was provided (${legacyQuest.map((f) => baseName(f.path)).join(', ')}). Open one recording at a time.`, notes }
  if (legacyQuest.length === 1) {
    if (legacyCapsule.length > 1) notes.push('More than one legacy capsule CSV was provided; only the first is used.')
    return { kind: 'legacy', quest: legacyQuest[0]!, capsule: legacyCapsule[0] ?? null, notes }
  }
  if (legacyCapsule.length) return { kind: 'error', code: 'missing-companion', message: 'This looks like a legacy capsule CSV. Open the Quest recording first, then add the capsule file from the Capsule panel.', notes }
  return { kind: 'error', code: notes.length ? 'invalid-schema' : 'empty-file', message: notes.length ? 'None of the files could be identified as a LabChase recording.' : 'No files were provided.', notes }
}

/** Build a v1 session from a plan; wraps import errors with the plan's notes. */
export function sessionFromPlan(plan: Extract<ImportPlan, { kind: 'v1' }>, synthetic = false): V1Session {
  try {
    const s = buildV1Session(plan.inputs, { label: plan.label, synthetic })
    for (const n of plan.notes) s.messages.push({ level: 'info', code: 'import.note', text: n })
    const kinds = new Set(plan.inputs.map((i) => i.kind))
    if (kinds.size === 1) s.messages.unshift({ level: 'warn', code: 'import.samples-only', text: 'Only samples.csv was imported. Overlay transitions are sample-resolution, lap status is unknown, and no runtime track or centerline geometry is available.' })
    return s
  } catch (e) {
    if (e instanceof V1ImportError) throw e
    throw new V1ImportError((e as Error).message)
  }
}
