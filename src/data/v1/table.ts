import { readCsvRows } from '../questParser'
import { parseNum } from '../numeric'
import type { QcMessage } from '../types'
import { COLUMNS, REQUIRED, SCHEMA_V1, type ColType, type FileKind } from './schema'

/** Why an import could not proceed. Shown to the user and logged with diagnostics. */
export type ImportErrorCode =
  | 'read-failed'
  | 'incomplete-read'
  | 'empty-file'
  | 'csv-parse'
  | 'missing-header'
  | 'no-data-rows'
  | 'invalid-schema'
  | 'missing-session-id'
  | 'session-mismatch'
  | 'missing-companion'
  | 'duplicate-file'
  | 'unusable'

/** What the parser actually saw in one file: logged on every import, attached to errors. */
export interface FileDiagnostic {
  file: string
  kind: FileKind
  bytes: number
  chars: number
  physicalLines: number
  header: string[]
  dataRows: number
  sessionIds: string[]
  /** Distinct schema values (first few). */
  schemas: string[]
  parseErrors: string[]
}

export class V1ImportError extends Error {
  readonly code: ImportErrorCode
  diagnostics: FileDiagnostic[]
  constructor(message: string, code: ImportErrorCode = 'unusable', diagnostics: FileDiagnostic[] = []) {
    super(message)
    this.name = 'V1ImportError'
    this.code = code
    this.diagnostics = diagnostics
  }
}

/**
 * A header-validated, column-typed CSV table. Numeric cells that are empty or
 * unparseable become NaN; booleans are tri-state (-1 unknown, 0 false, 1 true).
 * Nothing is defaulted to zero.
 */
export interface Table {
  kind: FileKind
  fileName: string
  header: string[]
  n: number
  /** 1-based physical CSV line of each row. */
  line: Int32Array
  num: Map<string, Float64Array>
  bool: Map<string, Int8Array>
  str: Map<string, string[]>
  /** Known columns present in the header. */
  present: Set<string>
  /** Header columns not in the v1 contract (kept out of the model, reported). */
  extra: string[]
  sessionIds: string[]
  diag: FileDiagnostic
}

const nanCache = new Map<number, Float64Array>()
const unknownCache = new Map<number, Int8Array>()

/** Numeric column, or an all-NaN array (shared, read-only) when the column is absent. */
export function numCol(t: Table, name: string): Float64Array {
  const c = t.num.get(name)
  if (c) return c
  let a = nanCache.get(t.n)
  if (!a) {
    a = new Float64Array(t.n).fill(Number.NaN)
    nanCache.set(t.n, a)
  }
  return a
}

export function boolCol(t: Table, name: string): Int8Array {
  const c = t.bool.get(name)
  if (c) return c
  let a = unknownCache.get(t.n)
  if (!a) {
    a = new Int8Array(t.n).fill(-1)
    unknownCache.set(t.n, a)
  }
  return a
}

export function strCol(t: Table, name: string): string[] {
  return t.str.get(name) ?? new Array<string>(t.n).fill('')
}

export function parseBool(s: string): { v: -1 | 0 | 1; ok: boolean; canonical: boolean } {
  if (s === 'true') return { v: 1, ok: true, canonical: true }
  if (s === 'false') return { v: 0, ok: true, canonical: true }
  if (s === '') return { v: -1, ok: true, canonical: true }
  const l = s.toLowerCase()
  if (l === 'true') return { v: 1, ok: true, canonical: false }
  if (l === 'false') return { v: 0, ok: true, canonical: false }
  return { v: -1, ok: false, canonical: false }
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`

const listCols = (cols: string[], k = 12) => cols.slice(0, k).map((c) => `"${c}"`).join(', ') + (cols.length > k ? `, … (${cols.length} in all)` : '')
const kb = (bytes: number) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${bytes.toLocaleString()} bytes`)

/**
 * Parse one v1 CSV. Throws V1ImportError (with a specific code and the
 * parser's diagnostics) only when the file cannot be used: empty, unparseable,
 * a required column missing, no data rows, no row of the v1 schema, or no
 * session_id value. Everything else is reported as a message.
 */
export function readTable(text: string, kind: FileKind, fileName: string, messages: QcMessage[], byteSize = text.length): Table {
  const spec = COLUMNS[kind]
  const parsed = readCsvRows(text)
  const { rows, lines } = parsed
  const diag: FileDiagnostic = { file: fileName, kind, bytes: byteSize, chars: text.length, physicalLines: parsed.physicalLines, header: [], dataRows: 0, sessionIds: [], schemas: [], parseErrors: parsed.errors.map((e) => e.message) }
  const fail = (message: string, code: ImportErrorCode): never => {
    throw new V1ImportError(message, code, [diag])
  }
  if (!rows.length) fail(byteSize > 0 && text.trim() ? `${fileName} could not be read as CSV (${kb(byteSize)}).` : `${fileName} is empty (${kb(byteSize)}).`, 'empty-file')
  const header = rows[0]!.map((h) => h.trim())
  while (header.length && !header[header.length - 1]) header.pop()
  diag.header = header

  // A quoted field that never closes swallows everything after it. On the final
  // line that is a partially written record (dropped below); anywhere else the
  // file is corrupt and nothing after that point can be trusted.
  const badQuote = parsed.errors.find((e) => e.line < parsed.physicalLines || rows.length === 1)
  if (badQuote) fail(`${fileName} is not valid CSV: ${badQuote.message}`, 'csv-parse')

  const index = new Map<string, number>()
  header.forEach((h, i) => {
    if (!h) return
    if (index.has(h)) {
      messages.push({ level: 'warn', code: 'header.duplicate', file: fileName, text: `Column "${h}" appears more than once in ${fileName}; the first occurrence is used.` })
      return
    }
    index.set(h, i)
  })

  const missingRequired = REQUIRED[kind].filter((c) => !index.has(c))
  if (missingRequired.length) {
    const looksLikeData = header[0] === SCHEMA_V1
    fail(
      looksLikeData
        ? `${fileName} has no header row: its first line already holds data ("${SCHEMA_V1}", …). The first line must be the column names.`
        : `${fileName} is missing required column${missingRequired.length > 1 ? 's' : ''} ${missingRequired.map((c) => `"${c}"`).join(', ')}. Its header has ${header.length} column${header.length === 1 ? '' : 's'}: ${listCols(header)}.`,
      'missing-header',
    )
  }
  const missingExpected = Object.keys(spec).filter((c) => !index.has(c))
  if (missingExpected.length) {
    messages.push({
      level: 'warn',
      code: 'header.missing-expected',
      file: fileName,
      text: `${fileName} lacks ${plural(missingExpected.length, 'expected column')} (${missingExpected.slice(0, 6).join(', ')}${missingExpected.length > 6 ? ', …' : ''}). Those values are treated as unavailable, not zero.`,
    })
  }
  const extra = header.filter((h) => h && !(h in spec))
  if (extra.length) {
    messages.push({ level: 'info', code: 'header.extra', file: fileName, text: `${fileName} has ${plural(extra.length, 'column')} outside the v1 contract (${extra.slice(0, 5).join(', ')}${extra.length > 5 ? ', …' : ''}); they are ignored.` })
  }

  // Data rows, cleaned to header width.
  const width = header.length
  const data: string[][] = []
  const dataLines: number[] = []
  let repeated = 0
  let longRows = 0
  let shortRows = 0
  let truncatedLast = false
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r]!.map((c) => c.trim())
    if (row[0] === header[0] && row.includes('session_id')) {
      repeated++
      continue
    }
    while (row.length > width && !row[row.length - 1]) row.pop()
    if (row.length > width) longRows++
    if (row.length < width || (r === rows.length - 1 && parsed.errors.length)) {
      if (r === rows.length - 1) truncatedLast = true
      else shortRows++
    }
    const cells = row.slice(0, width)
    while (cells.length < width) cells.push('')
    data.push(cells)
    dataLines.push(lines[r]!)
  }
  if (truncatedLast) {
    // A partially written final line is the usual signature of an interrupted recording.
    const lastLine = dataLines.pop()
    data.pop()
    messages.push({ level: 'warn', code: 'rows.truncated-final', file: fileName, line: lastLine, text: `The last line of ${fileName} is incomplete (fewer fields than the header or an unclosed quote; partially written?). It was dropped.` })
  }
  diag.dataRows = data.length
  if (!data.length) {
    const why = truncatedLast
      ? `${fileName} has a header but its only data line is incomplete (partially written), so it has no usable data rows.`
      : repeated
        ? `${fileName} has a header but only repeated header lines, no data rows.`
        : `${fileName} has a header but no data rows (${kb(byteSize)}, ${plural(parsed.physicalLines, 'line')}).`
    fail(`${why} If the recording has data, this copy is incomplete: it may have been copied while the headset was still writing it, or transferred incompletely (for example over USB/MTP before the headset re-indexed the file).`, 'no-data-rows')
  }
  if (repeated) messages.push({ level: 'info', code: 'rows.repeated-header', file: fileName, text: `Ignored ${plural(repeated, 'repeated header row')} in ${fileName}.` })
  if (shortRows) messages.push({ level: 'warn', code: 'rows.short', file: fileName, text: `${plural(shortRows, 'row')} in ${fileName} had fewer fields than the header; missing cells are treated as unavailable.` })
  if (longRows) messages.push({ level: 'warn', code: 'rows.long', file: fileName, text: `${plural(longRows, 'row')} in ${fileName} had non-empty extra fields; they were ignored.` })

  const n = data.length
  const num = new Map<string, Float64Array>()
  const bool = new Map<string, Int8Array>()
  const str = new Map<string, string[]>()
  const invalid: string[] = []
  let nonCanonicalBool = 0
  for (const [name, type] of Object.entries(spec) as [string, ColType][]) {
    const ci = index.get(name)
    if (ci === undefined) continue
    let bad = 0
    if (type === 'num') {
      const a = new Float64Array(n)
      for (let r = 0; r < n; r++) {
        const s = data[r]![ci]!
        const v = parseNum(s)
        a[r] = v
        if (s !== '' && !Number.isFinite(v)) bad++
      }
      num.set(name, a)
    } else if (type === 'bool') {
      const a = new Int8Array(n)
      for (let r = 0; r < n; r++) {
        const p = parseBool(data[r]![ci]!)
        a[r] = p.v
        if (!p.ok) bad++
        else if (!p.canonical) nonCanonicalBool++
      }
      bool.set(name, a)
    } else {
      const a = new Array<string>(n)
      for (let r = 0; r < n; r++) a[r] = data[r]![ci]!
      str.set(name, a)
    }
    if (bad) invalid.push(`${name} (${bad})`)
  }
  if (invalid.length) {
    messages.push({
      level: 'warn',
      code: 'cells.invalid',
      file: fileName,
      text: `${fileName}: non-numeric, non-finite or non-boolean cells were treated as unavailable in ${invalid.slice(0, 6).join(', ')}${invalid.length > 6 ? ', …' : ''}.`,
    })
  }
  if (nonCanonicalBool) messages.push({ level: 'info', code: 'cells.bool-case', file: fileName, text: `${fileName}: ${plural(nonCanonicalBool, 'boolean cell')} were not lowercase true/false; read case-insensitively.` })

  // Schema and session identity.
  const schema = str.get('schema')!
  let wrongSchema = 0
  let firstWrong = ''
  for (const s of schema) {
    if (s !== SCHEMA_V1) {
      wrongSchema++
      if (!firstWrong) firstWrong = s
    }
  }
  diag.schemas = [...new Set(schema)].slice(0, 5)
  if (wrongSchema === n) fail(`${fileName} is not a ${SCHEMA_V1} file: none of its ${plural(n, 'row')} declares schema ${SCHEMA_V1} (found "${firstWrong}").`, 'invalid-schema')
  if (wrongSchema) {
    messages.push({ level: 'error', code: 'schema.mismatch', file: fileName, text: `${plural(wrongSchema, 'row')} in ${fileName} do not declare schema ${SCHEMA_V1} (e.g. "${firstWrong}").` })
  }
  const sidCol = str.get('session_id')!
  const sessionIds = [...new Set(sidCol.filter(Boolean))]
  diag.sessionIds = sessionIds.slice(0, 10)
  if (!sessionIds.length) fail(`${fileName} has a session_id column, but it is empty in all ${plural(n, 'data row')}.`, 'missing-session-id')
  let noSid = 0
  for (const v of sidCol) if (!v) noSid++
  if (noSid) messages.push({ level: 'warn', code: 'session.empty-id', file: fileName, text: `${plural(noSid, 'row')} in ${fileName} have an empty session_id. They are kept; no session_id is filled in.` })

  return {
    kind,
    fileName,
    header,
    n,
    line: Int32Array.from(dataLines),
    num,
    bool,
    str,
    present: new Set([...index.keys()].filter((h) => h in spec)),
    extra,
    sessionIds,
    diag,
  }
}

/** A new table with rows reordered / subset by `order`. */
export function selectRows(t: Table, order: ArrayLike<number>): Table {
  const n = order.length
  const num = new Map<string, Float64Array>()
  const bool = new Map<string, Int8Array>()
  const str = new Map<string, string[]>()
  for (const [k, a] of t.num) {
    const b = new Float64Array(n)
    for (let i = 0; i < n; i++) b[i] = a[order[i]!]!
    num.set(k, b)
  }
  for (const [k, a] of t.bool) {
    const b = new Int8Array(n)
    for (let i = 0; i < n; i++) b[i] = a[order[i]!]!
    bool.set(k, b)
  }
  for (const [k, a] of t.str) {
    const b = new Array<string>(n)
    for (let i = 0; i < n; i++) b[i] = a[order[i]!]!
    str.set(k, b)
  }
  const line = new Int32Array(n)
  for (let i = 0; i < n; i++) line[i] = t.line[order[i]!]!
  return { ...t, n, line, num, bool, str }
}

/**
 * Order rows by elapsed_s (stable, so rows logged in the same instant keep
 * file order) and drop rows without a usable timestamp. Reports what changed.
 */
export function orderByTime(t: Table, messages: QcMessage[]): Table {
  const e = numCol(t, 'elapsed_s')
  const keep: number[] = []
  let backwards = 0
  let prev = -Infinity
  for (let i = 0; i < t.n; i++) {
    const v = e[i]!
    if (!Number.isFinite(v)) continue
    if (v < prev) backwards++
    prev = Math.max(prev, v)
    keep.push(i)
  }
  const dropped = t.n - keep.length
  if (dropped) messages.push({ level: 'warn', code: 'time.missing', file: t.fileName, text: `Dropped ${plural(dropped, 'row')} in ${t.fileName} without a valid elapsed_s.` })
  if (backwards) {
    keep.sort((a, b) => e[a]! - e[b]! || a - b)
    messages.push({ level: 'warn', code: 'time.non-monotonic', file: t.fileName, text: `elapsed_s goes backwards ${plural(backwards, 'time')} in ${t.fileName}. Rows were ordered by elapsed_s; original timestamps are kept unchanged.` })
  }
  return dropped || backwards ? selectRows(t, keep) : t
}
