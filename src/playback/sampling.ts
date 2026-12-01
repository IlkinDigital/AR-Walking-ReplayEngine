/**
 * Time -> sample lookup and interpolation, shared by the scene, charts and
 * readouts so every view agrees on the same instant.
 */

/** Largest index i with t[i] <= time (0 if time precedes the first sample). */
export function indexAt(t: ArrayLike<number>, time: number): number {
  const n = t.length
  if (n === 0 || !(time > t[0]!)) return 0
  if (time >= t[n - 1]!) return n - 1
  let lo = 0
  let hi = n - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (t[mid]! <= time) lo = mid
    else hi = mid
  }
  return lo
}

export interface SampleCursor {
  /** Floor sample index. */
  i: number
  /** Fraction toward sample i + 1 in [0, 1). */
  f: number
}

export function cursorAt(t: ArrayLike<number>, time: number, out: SampleCursor = { i: 0, f: 0 }): SampleCursor {
  const i = indexAt(t, time)
  out.i = i
  if (i >= t.length - 1) {
    out.f = 0
  } else {
    const dt = t[i + 1]! - t[i]!
    out.f = dt > 0 ? Math.min(1, Math.max(0, (time - t[i]!) / dt)) : 0
  }
  return out
}

/** Linear interpolation; NaN if either neighbour is missing (no gap-filling). */
export function lerpAt(v: ArrayLike<number>, c: SampleCursor): number {
  const a = v[c.i]!
  if (c.f === 0 || c.i + 1 >= v.length) return a
  const b = v[c.i + 1]!
  return a + (b - a) * c.f
}

/**
 * Normalised spherical interpolation of two unit quaternions (x,y,z,w),
 * taking the short path. Returns NaNs if either input is missing.
 */
export function slerp(
  a: ArrayLike<number>,
  ai: number,
  b: ArrayLike<number>,
  bi: number,
  f: number,
  out: [number, number, number, number],
): [number, number, number, number] {
  let ax = a[ai]!, ay = a[ai + 1]!, az = a[ai + 2]!, aw = a[ai + 3]!
  let bx = b[bi]!, by = b[bi + 1]!, bz = b[bi + 2]!, bw = b[bi + 3]!
  if (![ax, ay, az, aw, bx, by, bz, bw].every(Number.isFinite)) {
    out[0] = out[1] = out[2] = out[3] = Number.NaN
    return out
  }
  const la = Math.hypot(ax, ay, az, aw)
  const lb = Math.hypot(bx, by, bz, bw)
  ax /= la; ay /= la; az /= la; aw /= la
  bx /= lb; by /= lb; bz /= lb; bw /= lb
  let dot = ax * bx + ay * by + az * bz + aw * bw
  if (dot < 0) {
    bx = -bx; by = -by; bz = -bz; bw = -bw
    dot = -dot
  }
  let s0: number, s1: number
  if (dot > 0.9995) {
    s0 = 1 - f
    s1 = f
  } else {
    const theta = Math.acos(dot)
    const sin = Math.sin(theta)
    s0 = Math.sin((1 - f) * theta) / sin
    s1 = Math.sin(f * theta) / sin
  }
  const x = s0 * ax + s1 * bx, y = s0 * ay + s1 * by, z = s0 * az + s1 * bz, w = s0 * aw + s1 * bw
  const l = Math.hypot(x, y, z, w)
  out[0] = x / l; out[1] = y / l; out[2] = z / l; out[3] = w / l
  return out
}

/**
 * Min/max decimation for drawing a dense series into `buckets` pixel columns.
 * Returns index lists preserving extremes and NaN gaps. Used only for display.
 */
export function decimateIndices(t: ArrayLike<number>, v: ArrayLike<number>, t0: number, t1: number, buckets: number): number[] {
  const n = t.length
  if (n <= buckets * 2) return Array.from({ length: n }, (_, i) => i)
  const out: number[] = []
  const span = t1 - t0 || 1
  let b = -1
  let minI = -1, maxI = -1
  const flush = () => {
    if (minI < 0) return
    if (minI === maxI) out.push(minI)
    else if (minI < maxI) out.push(minI, maxI)
    else out.push(maxI, minI)
  }
  for (let i = 0; i < n; i++) {
    const bb = Math.floor(((t[i]! - t0) / span) * buckets)
    if (bb !== b) {
      flush()
      b = bb
      minI = maxI = -1
    }
    const val = v[i]!
    if (!Number.isFinite(val)) {
      flush()
      out.push(i)
      minI = maxI = -1
      continue
    }
    if (minI < 0 || val < v[minI]!) minI = i
    if (maxI < 0 || val > v[maxI]!) maxI = i
  }
  flush()
  return out
}
