import { clockToSeconds, DAY_S } from './clock'
import { parseNum } from './numeric'
import { readCsvRows } from './questParser'
import type { AlignedTarget, QcMessage, Session, Vec3Series } from './types'

const PREFIXES = ['Target', 'Capsule', 'Robot'] as const

export class TargetParseError extends Error {}

/**
 * Linear interpolation of y(t) at q, NaN outside [t0, tN] (no extrapolation).
 * `t` must be strictly increasing. Equivalent to np.interp(left=nan, right=nan).
 */
export function interpNoExtrapolate(t: Float64Array, y: Float64Array, q: number): number {
  const n = t.length
  if (!n || !(q >= t[0]!) || !(q <= t[n - 1]!)) return Number.NaN
  let lo = 0
  let hi = n - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (t[mid]! <= q) lo = mid
    else hi = mid
  }
  if (q === t[lo]) return y[lo]!
  if (q === t[hi]) return y[hi]!
  const f = (q - t[lo]!) / (t[hi]! - t[lo]!)
  return y[lo]! + f * (y[hi]! - y[lo]!)
}

/** Recorded positions found in the Quest CSV itself (legacy target_from_quest). */
export function targetFromSession(session: Session): AlignedTarget | null {
  if (!session.inlineTarget) return null
  const { series, prefix } = session.inlineTarget
  let first = Number.NaN
  let last = Number.NaN
  let count = 0
  for (let k = 0; k < session.n; k++) {
    if (Number.isFinite(series.x[k]!) && Number.isFinite(series.y[k]!) && Number.isFinite(series.z[k]!)) {
      if (!count) first = session.clockS[k]!
      last = session.clockS[k]!
      count++
    }
  }
  return {
    origin: 'recorded-inline',
    label: `Recorded ${prefix} positions`,
    series,
    coverage: { firstClockS: first, lastClockS: last, samples: count, maxGapS: Number.NaN },
    warnings: [],
  }
}

/**
 * Align a separate Time,Target.x,Target.y,Target.z recording (same Quest clock
 * and coordinate frame) to the session samples. Mirrors legacy target_from_file:
 * one whole-day shift for midnight, sort + de-duplicate times, linear
 * interpolation inside coverage only.
 */
export function alignTargetCsv(text: string, session: Session, fileName = 'target.csv'): AlignedTarget {
  const { rows } = readCsvRows(text)
  if (rows.length < 2) throw new TargetParseError('The capsule file has no data rows.')
  const header = rows[0]!.map((h) => h.trim())
  const prefix = PREFIXES.find((p) => ['x', 'y', 'z'].every((a) => header.includes(`${p}.${a}`)))
  const timeIdx = header.indexOf('Time')
  if (!prefix || timeIdx < 0) {
    throw new TargetParseError('The capsule file needs Time plus Target.x, Target.y, Target.z (or Capsule.* / Robot.*) columns.')
  }
  const ix = header.indexOf(`${prefix}.x`), iy = header.indexOf(`${prefix}.y`), iz = header.indexOf(`${prefix}.z`)
  const body = rows.slice(1).filter((r) => !(r[timeIdx]?.trim().toLowerCase() === 'time'))
  const rawTime = clockToSeconds(body.map((r) => r[timeIdx] ?? ''))
  const firstFinite = rawTime.find(Number.isFinite)
  if (firstFinite === undefined) throw new TargetParseError('No readable times in the capsule file.')
  const shift = Math.round((session.clockS[0]! - firstFinite) / DAY_S) * DAY_S

  const pts: { t: number; x: number; y: number; z: number }[] = []
  for (let r = 0; r < body.length; r++) {
    const t = rawTime[r]! + shift
    const x = parseNum(body[r]![ix]), y = parseNum(body[r]![iy]), z = parseNum(body[r]![iz])
    if (Number.isFinite(t) && Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) pts.push({ t, x, y, z })
  }
  pts.sort((a, b) => a.t - b.t)
  // np.unique keeps the first occurrence of each time after a stable sort.
  const uniq = pts.filter((p, i) => i === 0 || p.t !== pts[i - 1]!.t)
  const warnings: QcMessage[] = []
  if (uniq.length < pts.length) warnings.push({ level: 'info', code: 'target.duplicate-times', text: `${pts.length - uniq.length} duplicate capsule timestamps were ignored.` })
  if (body.length - pts.length > 0) warnings.push({ level: 'info', code: 'target.dropped', text: `${body.length - pts.length} capsule rows lacked a valid time or position.` })

  const sessionFirst = session.clockS[0]!
  const sessionLast = session.clockS[session.n - 1]!
  if (uniq.length < 2 || uniq[uniq.length - 1]!.t < sessionFirst || uniq[0]!.t > sessionLast) {
    throw new TargetParseError('Capsule timestamps do not overlap this Quest recording. Check that both files come from the same session and clock.')
  }
  const t = Float64Array.from(uniq, (p) => p.t)
  const xs = Float64Array.from(uniq, (p) => p.x)
  const ys = Float64Array.from(uniq, (p) => p.y)
  const zs = Float64Array.from(uniq, (p) => p.z)
  let maxGap = 0
  for (let i = 1; i < t.length; i++) maxGap = Math.max(maxGap, t[i]! - t[i - 1]!)

  const series: Vec3Series = { x: new Float64Array(session.n), y: new Float64Array(session.n), z: new Float64Array(session.n) }
  let covered = 0
  for (let k = 0; k < session.n; k++) {
    const q = session.clockS[k]!
    series.x[k] = interpNoExtrapolate(t, xs, q)
    series.y[k] = interpNoExtrapolate(t, ys, q)
    series.z[k] = interpNoExtrapolate(t, zs, q)
    if (Number.isFinite(series.x[k]!)) covered++
  }
  if (covered < session.n) {
    warnings.push({ level: 'warn', code: 'target.partial', text: `Capsule data covers ${covered} of ${session.n} Quest samples. Outside that range the capsule is not shown (no extrapolation).` })
  }
  if (maxGap > 0.5) {
    warnings.push({ level: 'warn', code: 'target.gap', text: `Longest gap between capsule samples is ${maxGap.toFixed(2)} s; positions inside gaps are linear interpolations.` })
  }
  return {
    origin: 'recorded-file',
    label: `Recorded ${prefix} positions (${fileName})`,
    series,
    coverage: { firstClockS: t[0]!, lastClockS: t[t.length - 1]!, samples: t.length, maxGapS: maxGap },
    warnings,
  }
}
