/**
 * Speed and acceleration DERIVED from recorded headset positions.
 *
 * Quest samples arrive at ~19 Hz with jittered timestamps, so naive
 * finite differences are dominated by noise. Instead, each value is the
 * derivative of a least-squares local polynomial fitted over a short time
 * window centred on the sample (Savitzky–Golay style, on real times), which:
 *   - handles irregular sample spacing exactly (it uses real times);
 *   - smooths sub-centimetre tracking jitter without a fixed sample count;
 *   - never reaches across a sample gap: windows are confined to gap-free
 *     segments, and values are NaN where too few samples are available.
 *
 * Speed is HORIZONTAL (X/Z ground plane): vertical head bob is excluded.
 * Acceleration is TANGENTIAL: d(speed)/dt, + speeding up, − slowing down.
 * These describe the headset, not the body centre of mass.
 */

export interface KinematicsOptions {
  /** Half-width of the velocity fitting window, seconds. */
  speedHalfWindowS: number
  /** Half-width of the window used to differentiate speed, seconds. */
  accelHalfWindowS: number
  /** Gaps longer than this split the series into independent segments. */
  gapThresholdS: number
  /** Minimum samples inside a window for a value to be reported. */
  minSamples: number
}

export const DEFAULT_KINEMATICS: KinematicsOptions = {
  speedHalfWindowS: 0.25,
  accelHalfWindowS: 0.35,
  gapThresholdS: 0.5,
  minSamples: 4,
}

export interface Kinematics {
  /** Horizontal speed, m/s. NaN where not computable. */
  speed: Float64Array
  /** Tangential acceleration d(speed)/dt, m/s². NaN where not computable. */
  accel: Float64Array
  options: KinematicsOptions
}

/** [start, end) index ranges with no inter-sample gap above the threshold. */
export function gapFreeSegments(t: ArrayLike<number>, gapThresholdS: number): [number, number][] {
  const out: [number, number][] = []
  let start = 0
  for (let i = 1; i < t.length; i++) {
    if (t[i]! - t[i - 1]! > gapThresholdS) {
      out.push([start, i])
      start = i
    }
  }
  if (t.length) out.push([start, t.length])
  return out
}

/**
 * Derivative of y with respect to t AT t[i], from samples within ±half of t[i]
 * restricted to [a, b). Fits y = c0 + c1·τ + c2·τ² (τ = t − t[i]) and returns
 * c1, which is exact for constant acceleration even when jitter leaves the
 * window unevenly filled. Near segment edges (one-sided windows), where a
 * quadratic would amplify noise, it falls back to a straight-line slope.
 * NaN for too few finite samples or a degenerate time span.
 */
function localDerivative(t: ArrayLike<number>, y: ArrayLike<number>, i: number, a: number, b: number, half: number, minSamples: number): number {
  const ti = t[i]!
  let lo = i
  while (lo > a && ti - t[lo - 1]! <= half) lo--
  let hi = i
  while (hi < b - 1 && t[hi + 1]! - ti <= half) hi++
  let n = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, y0 = 0, y1 = 0, y2 = 0
  for (let k = lo; k <= hi; k++) {
    const v = y[k]!
    if (!Number.isFinite(v)) continue
    const u = t[k]! - ti
    const u2 = u * u
    n++
    s1 += u; s2 += u2; s3 += u2 * u; s4 += u2 * u2
    y0 += v; y1 += v * u; y2 += v * u2
  }
  if (n < minSamples) return Number.NaN
  const mean = s1 / n
  const symmetric = Math.abs(mean) < 0.25 * half
  if (symmetric && n >= 5) {
    // Normal equations [[n,s1,s2],[s1,s2,s3],[s2,s3,s4]]·c = [y0,y1,y2]; Cramer for c1.
    const det = n * (s2 * s4 - s3 * s3) - s1 * (s1 * s4 - s3 * s2) + s2 * (s1 * s3 - s2 * s2)
    if (Math.abs(det) > 1e-18) {
      const d1 = n * (y1 * s4 - s3 * y2) - y0 * (s1 * s4 - s3 * s2) + s2 * (s1 * y2 - y1 * s2)
      return d1 / det
    }
  }
  // Straight-line slope (centred) for short or one-sided windows.
  const stt = s2 - (s1 * s1) / n
  return stt > 1e-6 ? (y1 - (s1 * y0) / n) / stt : Number.NaN
}

export function computeKinematics(
  t: ArrayLike<number>,
  x: ArrayLike<number>,
  z: ArrayLike<number>,
  options: Partial<KinematicsOptions> = {},
): Kinematics {
  const o = { ...DEFAULT_KINEMATICS, ...options }
  const n = t.length
  const speed = new Float64Array(n).fill(Number.NaN)
  const accel = new Float64Array(n).fill(Number.NaN)
  for (const [a, b] of gapFreeSegments(t, o.gapThresholdS)) {
    for (let i = a; i < b; i++) {
      const vx = localDerivative(t, x, i, a, b, o.speedHalfWindowS, o.minSamples)
      const vz = localDerivative(t, z, i, a, b, o.speedHalfWindowS, o.minSamples)
      speed[i] = Math.hypot(vx, vz)
    }
    for (let i = a; i < b; i++) accel[i] = localDerivative(t, speed, i, a, b, o.accelHalfWindowS, o.minSamples)
  }
  return { speed, accel, options: o }
}
