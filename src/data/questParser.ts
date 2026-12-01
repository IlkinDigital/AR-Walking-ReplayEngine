import { parseCsv, type CsvResult } from './csv'
import { clockToSeconds } from './clock'
import { decodeOverlayStream, type FlashingCell } from './overlays'
import { median, parseNum } from './numeric'
import {
  CANONICAL_COLUMNS,
  REQUIRED_COLUMNS,
  type CanonicalColumn,
  type LapMarker,
  type QcMessage,
  type QuaternionSeries,
  type Session,
  type Vec3Series,
} from './types'

export class QuestParseError extends Error {}

/** Header key used only for reported alias matching: case, spaces, punctuation ignored. */
const headerKey = (h: string) => h.toLowerCase().replace(/[\s_.\-/]+/g, '')

const INLINE_TARGET_PREFIXES = ['Target', 'Capsule', 'Robot'] as const

/**
 * Read CSV text into string rows, skipping rows that are entirely blank.
 * Shared by the legacy, capsule and labchase_replay_v1 readers; see csv.ts for
 * the line-ending, BOM and quoting rules.
 */
export function readCsvRows(text: string): CsvResult {
  return parseCsv(text)
}

export interface ParseOptions {
  fileName?: string
  byteSize?: number
  synthetic?: boolean
}

/** Resolve canonical columns; exact names first, then reported case/punctuation aliases. */
function resolveColumns(header: string[], warnings: QcMessage[]): Partial<Record<CanonicalColumn, number>> {
  const columns: Partial<Record<CanonicalColumn, number>> = {}
  const seen = new Map<string, number>()
  header.forEach((h, i) => {
    if (!h) return
    if (seen.has(h)) {
      warnings.push({ level: 'warn', code: 'header.duplicate', text: `Column "${h}" appears more than once; the first occurrence is used.` })
      return
    }
    seen.set(h, i)
  })
  for (const canon of CANONICAL_COLUMNS) {
    const exact = seen.get(canon)
    if (exact !== undefined) {
      columns[canon] = exact
      continue
    }
    const key = headerKey(canon)
    const alias = header.findIndex((h) => h && headerKey(h) === key)
    if (alias >= 0) {
      columns[canon] = alias
      warnings.push({
        level: 'warn',
        code: 'header.alias',
        text: `Header "${header[alias]}" was read as "${canon}" (differs only in case or punctuation). Confirm this is the same field.`,
      })
    }
  }
  return columns
}

function detectQuaternion(header: string[]): { prefix: string; idx: [number, number, number, number]; names: [string, string, string, string] } | null {
  const groups = new Map<string, Partial<Record<'x' | 'y' | 'z' | 'w', number>>>()
  header.forEach((h, i) => {
    const m = /^(.*?)[._ ]?q?([xyzw])$/i.exec(h.trim())
    if (!m || !/(rot|quat|orient)/i.test(m[1]!)) return
    const g = groups.get(m[1]!) ?? {}
    g[m[2]!.toLowerCase() as 'x' | 'y' | 'z' | 'w'] = i
    groups.set(m[1]!, g)
  })
  for (const [prefix, g] of groups) {
    if (g.x !== undefined && g.y !== undefined && g.z !== undefined && g.w !== undefined) {
      return { prefix, idx: [g.x, g.y, g.z, g.w], names: [header[g.x]!, header[g.y]!, header[g.z]!, header[g.w]!] }
    }
  }
  return null
}

/**
 * Parse a Quest LabChase CSV with the same tolerance rules as legacy parse_csv:
 * trailing Unity commas, repeated header rows, blank rows, HH-mm-ss.fff time
 * with midnight rollover, and dropped rows without valid time/position.
 */
export function parseQuestCsv(text: string, opts: ParseOptions = {}): Session {
  const warnings: QcMessage[] = []
  const { rows, lines } = readCsvRows(text)
  if (!rows.length) throw new QuestParseError('The CSV is empty.')

  const header = rows[0]!.map((h) => h.trim())
  while (header.length && !header[header.length - 1]) header.pop()
  const columns = resolveColumns(header, warnings)
  const missing = REQUIRED_COLUMNS.filter((c) => columns[c] === undefined)
  if (missing.length) {
    throw new QuestParseError(
      `This file is missing required column${missing.length > 1 ? 's' : ''} ${missing.map((m) => `"${m}"`).join(', ')}. Found: ${header.map((h) => `"${h}"`).join(', ') || 'no header'}.`,
    )
  }

  // Clean every data row to header width.
  const width = header.length
  const timeIdx = columns.Time!
  const data: string[][] = []
  const dataLines: number[] = []
  let repeated = 0
  let extra = 0
  let short = 0
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r]!.slice()
    const trimmed = row.map((v) => v.trim())
    if ((trimmed[0]?.toLowerCase() === 'time' || trimmed[timeIdx]?.toLowerCase() === 'time') && trimmed.includes('Position.x')) {
      repeated++
      continue
    }
    while (row.length > width && !row[row.length - 1]!.trim()) row.pop()
    if (row.length > width) extra++
    if (row.length < width) short++
    const cells = row.slice(0, width).map((v) => v.trim())
    while (cells.length < width) cells.push('')
    data.push(cells)
    dataLines.push(lines[r]!)
  }
  if (repeated) warnings.push({ level: 'info', code: 'rows.repeated-header', text: `Ignored ${repeated} repeated header row${repeated > 1 ? 's' : ''}.` })
  if (extra) warnings.push({ level: 'warn', code: 'rows.extra-fields', text: `Trimmed non-empty extra fields in ${extra} row${extra > 1 ? 's' : ''}; review the export format.` })
  if (short) warnings.push({ level: 'info', code: 'rows.short', text: `${short} row${short > 1 ? 's were' : ' was'} shorter than the header; missing cells were treated as empty.` })

  const col = (name: CanonicalColumn) => columns[name]
  const cell = (row: string[], name: CanonicalColumn) => {
    const i = col(name)
    return i === undefined ? '' : (row[i] ?? '')
  }

  // Time is unwrapped over all rows (legacy did this before dropping rows).
  const allClock = clockToSeconds(data.map((r) => r[timeIdx] ?? ''))
  const px = col('Position.x')!, py = col('Position.y')!, pz = col('Position.z')!
  const valid: number[] = []
  const sampleOf = new Int32Array(data.length).fill(-1)
  let badTime = 0
  let badPos = 0
  let firstBadTime = ''
  for (let r = 0; r < data.length; r++) {
    const row = data[r]!
    const tOk = Number.isFinite(allClock[r]!)
    const pOk = Number.isFinite(parseNum(row[px])) && Number.isFinite(parseNum(row[py])) && Number.isFinite(parseNum(row[pz]))
    if (!tOk) {
      badTime++
      if (!firstBadTime) firstBadTime = row[timeIdx] ?? ''
    } else if (!pOk) badPos++
    if (tOk && pOk) {
      sampleOf[r] = valid.length
      valid.push(r)
    }
  }
  const dropped = data.length - valid.length
  if (dropped) {
    const detail = [badTime ? `${badTime} without a readable time${firstBadTime ? ` (e.g. "${firstBadTime}")` : ''}` : '', badPos ? `${badPos} with missing or non-numeric position` : '']
      .filter(Boolean)
      .join(', ')
    warnings.push({ level: 'warn', code: 'rows.dropped', text: `Dropped ${dropped} row${dropped > 1 ? 's' : ''}: ${detail}.` })
  }
  const n = valid.length
  if (!n) throw new QuestParseError('No rows have both a valid Time and a numeric Position.x/y/z.')

  const line = new Int32Array(n)
  const timeText: string[] = new Array(n)
  const clockS = new Float64Array(n)
  const elapsedS = new Float64Array(n)
  const position: Vec3Series = { x: new Float64Array(n), y: new Float64Array(n), z: new Float64Array(n) }
  const optional = (name: CanonicalColumn) => (col(name) === undefined ? null : new Float64Array(n))
  const distance = optional('Distance')
  const legacyDeviation = optional('Deviation')
  const pitch = optional('Pitch')
  const yaw = optional('Yaw')
  const roll = optional('Roll')
  const cornerText = col('Corner') === undefined ? null : new Array<string>(n)
  const lapMarker: LapMarker[] = new Array(n)
  let unknownMarkers = 0
  let firstUnknownMarker = ''

  for (let k = 0; k < n; k++) {
    const r = valid[k]!
    const row = data[r]!
    line[k] = dataLines[r]!
    timeText[k] = row[timeIdx] ?? ''
    clockS[k] = allClock[r]!
    position.x[k] = parseNum(row[px])
    position.y[k] = parseNum(row[py])
    position.z[k] = parseNum(row[pz])
    if (distance) distance[k] = parseNum(cell(row, 'Distance'))
    if (legacyDeviation) legacyDeviation[k] = parseNum(cell(row, 'Deviation'))
    if (pitch) pitch[k] = parseNum(cell(row, 'Pitch'))
    if (yaw) yaw[k] = parseNum(cell(row, 'Yaw'))
    if (roll) roll[k] = parseNum(cell(row, 'Roll'))
    if (cornerText) cornerText[k] = cell(row, 'Corner')
    lapMarker[k] = ''
  }

  // Lap markers: legacy compares the trimmed, lower-cased value to start/stop.
  // A marker on a dropped row is moved to the nearest valid sample in the
  // direction that keeps the lap closed (Start -> next, Stop -> previous).
  if (col('Start/Stop') !== undefined) {
    let lastValid = -1
    for (let r = 0; r < data.length; r++) {
      if (sampleOf[r]! >= 0) lastValid = sampleOf[r]!
      const v = cell(data[r]!, 'Start/Stop').toLowerCase()
      if (!v) continue
      if (v !== 'start' && v !== 'stop') {
        unknownMarkers++
        if (!firstUnknownMarker) firstUnknownMarker = cell(data[r]!, 'Start/Stop')
        continue
      }
      if (sampleOf[r]! >= 0) {
        lapMarker[sampleOf[r]!] = v
        continue
      }
      const target = v === 'start' ? (lastValid + 1 < n ? lastValid + 1 : -1) : lastValid
      if (target >= 0 && !lapMarker[target]) {
        lapMarker[target] = v
        warnings.push({ level: 'warn', code: 'laps.marker-on-dropped-row', text: `${v === 'start' ? 'Start' : 'Stop'} marker was on a row without valid position; it was applied to the ${v === 'start' ? 'next' : 'previous'} valid sample.`, line: dataLines[r] })
      } else {
        warnings.push({ level: 'warn', code: 'laps.marker-lost', text: `${v} marker on a row without valid position could not be placed.`, line: dataLines[r] })
      }
    }
  }
  if (unknownMarkers) {
    warnings.push({ level: 'warn', code: 'laps.unknown-marker', text: `${unknownMarkers} Start/Stop value${unknownMarkers > 1 ? 's were' : ' was'} not "Start" or "Stop" (e.g. "${firstUnknownMarker}") and ${unknownMarkers > 1 ? 'were' : 'was'} ignored.` })
  }

  const t0 = clockS[0]!
  let nonMonotonic = 0
  for (let k = 0; k < n; k++) {
    elapsedS[k] = clockS[k]! - t0
    if (k && elapsedS[k]! < elapsedS[k - 1]!) nonMonotonic++
  }
  if (nonMonotonic) warnings.push({ level: 'warn', code: 'time.non-monotonic', text: `Timestamps go backwards ${nonMonotonic} time${nonMonotonic > 1 ? 's' : ''}. Check for merged sessions or clock changes; playback holds time steady across those samples.` })

  // Overlay stream decoded over every data row, dropped rows included.
  const flashCol = col('Flashing')
  const flashing: FlashingCell[] = data.map((row, r) => ({
    line: dataLines[r]!,
    text: flashCol === undefined ? '' : (row[flashCol] ?? ''),
    clockS: allClock[r]!,
    sampleIndex: sampleOf[r]!,
  }))
  const overlay = decodeOverlayStream(flashing, n)
  const undecoded = overlay.events.filter((e) => e.kind === 'undecoded')
  if (undecoded.length) {
    warnings.push({ level: 'warn', code: 'overlay.undecoded', text: `${undecoded.length} Flashing marker${undecoded.length > 1 ? 's' : ''} could not be decoded (e.g. "${undecoded[0]!.raw}"). Overlay state after ${undecoded.length > 1 ? 'them' : 'it'} is marked uncertain until the next decodable marker.`, line: undecoded[0]!.line })
  }
  const droppedEvents = overlay.events.filter((e) => e.onDroppedRow)
  if (droppedEvents.length) {
    warnings.push({ level: 'warn', code: 'overlay.on-dropped-row', text: `${droppedEvents.length} overlay marker${droppedEvents.length > 1 ? 's were' : ' was'} on rows without valid position. The state change is applied from the next valid sample.`, line: droppedEvents[0]!.line })
  }
  if (flashCol === undefined) warnings.push({ level: 'info', code: 'overlay.no-column', text: 'No Flashing column: overlay-manager state is unavailable for this file.' })

  // Optional inline target positions (legacy target_from_quest).
  let inlineTarget: Session['inlineTarget'] = null
  for (const prefix of INLINE_TARGET_PREFIXES) {
    const idx = (['x', 'y', 'z'] as const).map((a) => header.indexOf(`${prefix}.${a}`))
    if (idx.every((i) => i >= 0)) {
      const series: Vec3Series = { x: new Float64Array(n), y: new Float64Array(n), z: new Float64Array(n) }
      for (let k = 0; k < n; k++) {
        const row = data[valid[k]!]!
        series.x[k] = parseNum(row[idx[0]!])
        series.y[k] = parseNum(row[idx[1]!])
        series.z[k] = parseNum(row[idx[2]!])
      }
      inlineTarget = { series, prefix }
      warnings.push({ level: 'info', code: 'target.inline', text: `Recorded ${prefix}.x/y/z columns found in the Quest CSV.` })
      break
    }
  }

  // Optional recorded head quaternion (future recordings).
  let quaternion: QuaternionSeries | null = null
  const q = detectQuaternion(header)
  if (q) {
    const xyzw = new Float64Array(n * 4)
    let validQ = 0
    for (let k = 0; k < n; k++) {
      const row = data[valid[k]!]!
      const v = q.idx.map((i) => parseNum(row[i]))
      const len = Math.hypot(v[0]!, v[1]!, v[2]!, v[3]!)
      const ok = v.every(Number.isFinite) && len > 1e-6
      for (let c = 0; c < 4; c++) xyzw[k * 4 + c] = ok ? v[c]! / len : Number.NaN
      if (ok) validQ++
    }
    quaternion = { xyzw, columns: q.names }
    warnings.push({ level: 'info', code: 'orientation.quaternion', text: `Head quaternion columns found (${q.names.join(', ')}); ${validQ} of ${n} samples valid. Their reference frame is assumed to match the position frame; verify before interpreting.` })
  }

  const dts: number[] = []
  let maxGap = 0
  let maxGapAt = 0
  for (let k = 1; k < n; k++) {
    const dt = elapsedS[k]! - elapsedS[k - 1]!
    dts.push(dt)
    if (dt > maxGap) {
      maxGap = dt
      maxGapAt = elapsedS[k - 1]!
    }
  }
  const medianDt = median(dts)
  if (Number.isFinite(medianDt) && maxGap > Math.max(0.5, medianDt * 8)) {
    warnings.push({ level: 'warn', code: 'time.gap', text: `Longest gap between samples is ${maxGap.toFixed(2)} s (median ${(medianDt * 1000).toFixed(0)} ms). Playback interpolates position across gaps; the timeline marks them.` })
  }
  const recognized = new Set<number>(Object.values(columns))
  if (q) q.idx.forEach((i) => recognized.add(i))
  if (inlineTarget) (['x', 'y', 'z'] as const).forEach((a) => recognized.add(header.indexOf(`${inlineTarget!.prefix}.${a}`)))
  const unrecognized = header.filter((h, i) => h && !recognized.has(i))
  if (unrecognized.length) {
    warnings.push({ level: 'info', code: 'header.extra', text: `Columns kept as-is but not interpreted: ${unrecognized.join(', ')}.` })
  }

  const fileName = opts.fileName ?? 'recording.csv'
  return {
    source: {
      fileName,
      byteSize: opts.byteSize ?? text.length,
      synthetic: Boolean(opts.synthetic) || /synthetic/i.test(fileName),
    },
    header,
    columns,
    n,
    line,
    timeText,
    clockS,
    elapsedS,
    position,
    distance,
    legacyDeviation,
    pitch,
    yaw,
    roll,
    cornerText,
    lapMarker,
    overlay,
    inlineTarget,
    quaternion,
    stats: { medianDtS: medianDt, maxGapS: maxGap, maxGapAtS: maxGapAt, nonMonotonic },
    warnings,
  }
}
