const NUM_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/

/** Strict decimal parse. Empty, text, and non-finite values become NaN. */
export function parseNum(text: string | undefined): number {
  if (text === undefined) return Number.NaN
  const s = text.trim()
  if (!s || !NUM_RE.test(s)) return Number.NaN
  return Number(s)
}

export function median(values: ArrayLike<number>): number {
  const arr = Array.from(values).filter(Number.isFinite).sort((a, b) => a - b)
  if (!arr.length) return Number.NaN
  const m = arr.length >> 1
  return arr.length % 2 ? arr[m]! : (arr[m - 1]! + arr[m]!) / 2
}

export function finiteStats(values: ArrayLike<number>): { mean: number; max: number; rms: number; p95: number; count: number } {
  const arr: number[] = []
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!
    if (Number.isFinite(v)) arr.push(v)
  }
  if (!arr.length) return { mean: Number.NaN, max: Number.NaN, rms: Number.NaN, p95: Number.NaN, count: 0 }
  let sum = 0
  let sq = 0
  let max = -Infinity
  for (const v of arr) {
    sum += v
    sq += v * v
    if (v > max) max = v
  }
  arr.sort((a, b) => a - b)
  const p95 = arr[Math.min(arr.length - 1, Math.ceil(0.95 * arr.length) - 1)]!
  return { mean: sum / arr.length, max, rms: Math.sqrt(sq / arr.length), p95, count: arr.length }
}
