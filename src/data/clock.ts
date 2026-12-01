/**
 * Quest writes time of day as HH-mm-ss.fff with no date. The legacy parser
 * replaced every "-" with ":" and parsed a timedelta; we accept the same
 * shapes (H+:MM:SS[.fff] after replacement) and nothing looser.
 */
const CLOCK_RE = /^(\d+):(\d{1,2}):(\d{1,2}(?:\.\d*)?)$/

export const DAY_S = 86400
const HALF_DAY_S = 43200

/** Parse one Quest time cell to seconds since midnight, or NaN. */
export function parseClockCell(text: string): number {
  const s = text.trim().replaceAll('-', ':')
  const m = CLOCK_RE.exec(s)
  if (!m) return Number.NaN
  const h = Number(m[1])
  const min = Number(m[2])
  const sec = Number(m[3])
  if (min >= 60 || sec >= 60) return Number.NaN
  return h * 3600 + min * 60 + sec
}

/**
 * Convert time cells to monotonic absolute seconds, unwrapping midnight
 * rollovers. A rollover is assumed when a time is more than 12 h earlier than
 * the previous valid time (identical rule to legacy clock_to_seconds).
 */
export function clockToSeconds(cells: readonly string[]): Float64Array {
  const out = new Float64Array(cells.length)
  let rollover = 0
  let prev: number | null = null
  for (let j = 0; j < cells.length; j++) {
    const v = parseClockCell(cells[j] ?? '')
    if (!Number.isFinite(v)) {
      out[j] = Number.NaN
      continue
    }
    let current = v + rollover
    if (prev !== null && current < prev - HALF_DAY_S) {
      rollover += DAY_S
      current += DAY_S
    }
    out[j] = current
    prev = current
  }
  return out
}

/** Format absolute clock seconds back to the Quest wall-clock HH:MM:SS.fff. */
export function formatClock(clockS: number): string {
  if (!Number.isFinite(clockS)) return '—'
  const day = ((clockS % DAY_S) + DAY_S) % DAY_S
  const h = Math.floor(day / 3600)
  const m = Math.floor((day % 3600) / 60)
  const s = day - h * 3600 - m * 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s.toFixed(3).padStart(6, '0')}`
}
