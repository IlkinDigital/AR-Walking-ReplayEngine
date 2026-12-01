import type { TrackConfig, TrackSource } from '../data/types'
import { TRACK, TRACK_XZ, UNITY_WORLD_CORNERS, type TravelDirection } from './trackConfig'

export type Corners = [number, number][]

export class TrackError extends Error {}

/** The LabChase track (trackConfig.ts) as the reference used everywhere by default. */
export const CANONICAL_TRACK: TrackConfig = Object.freeze({
  corners: TRACK_XZ.map((c) => [c[0], c[1]] as [number, number]),
  source: 'canonical' as const,
  note: `LabChase track, Corner0-relative, ${TRACK.width} × ${TRACK.depth} m`,
})

export function isCanonicalCorners(c: Corners): boolean {
  return c.length === 4 && c.every((p, i) => Math.abs(p[0] - TRACK_XZ[i]![0]) < 1e-9 && Math.abs(p[1] - TRACK_XZ[i]![1]) < 1e-9)
}

/**
 * Non-fatal checks for custom corners that look like they mix frames, e.g. a
 * Unity WORLD x (32.67) used as a Corner0-relative coordinate.
 */
export function cornerFrameWarnings(c: Corners): string[] {
  const out: string[] = []
  const worldX = new Set<number>(UNITY_WORLD_CORNERS.map((w) => w.x as number))
  if (c.some(([x]) => [...worldX].some((w) => Math.abs(x - w) < 1e-6))) {
    out.push(`A corner uses x = 32.67 or -3.864, which are Unity world coordinates. In Corner0-relative coordinates the far corners are at x = ${TRACK.width}.`)
  }
  return out
}

const cross2 = (ax: number, az: number, bx: number, bz: number) => ax * bz - az * bx

/**
 * Validate four [x, z] waypoints with the legacy parse_corners rules: P0 within
 * 0.5 of the Points[0] origin, no zero-length edge, and a simple convex
 * quadrilateral in perimeter order.
 */
export function validateCorners(c: Corners): Corners {
  if (c.length !== 4 || c.some((p) => p.length !== 2 || !p.every(Number.isFinite))) {
    throw new TrackError('Enter exactly four finite x,z pairs.')
  }
  if (Math.hypot(c[0]![0], c[0]![1]) > 0.5) {
    throw new TrackError('Corner0 should be (0, 0): the replay uses Corner0-relative coordinates. Check that these are not Unity world coordinates.')
  }
  for (let k = 0; k < 4; k++) {
    const a = c[k]!, b = c[(k + 1) % 4]!
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) throw new TrackError(`Edge P${k}→P${(k + 1) % 4} has zero length.`)
  }
  const crosses = [0, 1, 2, 3].map((i) => {
    const a = c[i]!, b = c[(i + 1) % 4]!, d = c[(i + 2) % 4]!
    return cross2(b[0] - a[0], b[1] - a[1], d[0] - b[0], d[1] - b[1])
  })
  if (Math.max(...crosses) * Math.min(...crosses) <= 0) {
    throw new TrackError('Waypoints must go around a simple rectangle in perimeter order without crossing.')
  }
  return c.map((p) => [p[0], p[1]] as [number, number])
}

/** Parse the legacy text format: four lines "x,z" (";" also accepted). Empty -> null. */
export function parseCornersText(text: string): Corners | null {
  if (!text.trim()) return null
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const rows: Corners = []
  for (const l of lines) {
    const comps = l.replaceAll(';', ',').split(',').map((s) => s.trim())
    if (comps.length !== 2) throw new TrackError(`Each line needs exactly x,z — "${l}" does not.`)
    const x = Number(comps[0]), z = Number(comps[1])
    if (comps[0] === '' || comps[1] === '' || !Number.isFinite(x) || !Number.isFinite(z)) throw new TrackError(`"${l}" is not a pair of numbers.`)
    rows.push([x, z])
  }
  return validateCorners(rows)
}

export function cornersToText(c: Corners): string {
  return c.map(([x, z]) => `${x},${z}`).join('\n')
}

/** Geometry facts that help a researcher sanity-check measured corners. */
export function describeTrack(c: Corners) {
  const len = (i: number) => Math.hypot(c[(i + 1) % 4]![0] - c[i]![0], c[(i + 1) % 4]![1] - c[i]![1])
  const sides = [0, 1, 2, 3].map(len)
  const angles = [0, 1, 2, 3].map((i) => {
    const p = c[(i + 3) % 4]!, q = c[i]!, r = c[(i + 1) % 4]!
    const ux = p[0] - q[0], uz = p[1] - q[1], vx = r[0] - q[0], vz = r[1] - q[1]
    const cos = (ux * vx + uz * vz) / (Math.hypot(ux, uz) * Math.hypot(vx, vz))
    return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI
  })
  const maxAngleError = Math.max(...angles.map((a) => Math.abs(a - 90)))
  const perimeter = sides.reduce((s, v) => s + v, 0)
  const sign = Math.sign(cross2(c[1]![0] - c[0]![0], c[1]![1] - c[0]![1], c[2]![0] - c[1]![0], c[2]![1] - c[1]![1]))
  return { sides, angles, maxAngleError, perimeter, winding: sign > 0 ? ('counter-clockwise' as const) : ('clockwise' as const) }
}

export interface ReferenceResult {
  /** Unsigned horizontal (XZ) distance to the nearest reference segment. */
  dist: Float64Array
  /** + outside the track polygon, − inside. See MIGRATION_NOTES for the convention. */
  signed: Float64Array
  nearestX: Float64Array
  nearestZ: Float64Array
  segment: Int8Array
}

/**
 * The four corners re-ordered as they are passed when travelling in
 * `direction` (seen from above, +X right, +Z up), starting at Corner0.
 * Each entry keeps its original corner index so labels stay "CornerN".
 */
export function travelLoop(c: Corners, direction: TravelDirection = TRACK.direction): { index: number; x: number; z: number }[] {
  const listed = describeTrack(c).winding
  const order = listed === direction ? [0, 1, 2, 3] : [0, 3, 2, 1]
  return order.map((i) => ({ index: i, x: c[i]![0], z: c[i]![1] }))
}

/** Point-in-convex-quad test in the XZ plane (boundary counts as inside). */
function insideConvex(c: Corners, x: number, z: number): boolean {
  let pos = false
  let neg = false
  for (let i = 0; i < 4; i++) {
    const a = c[i]!, b = c[(i + 1) % 4]!
    const s = cross2(b[0] - a[0], b[1] - a[1], x - a[0], z - a[1])
    if (s > 0) pos = true
    if (s < 0) neg = true
  }
  return !(pos && neg)
}

/**
 * Closest point on each of the four XZ line segments; keeps the nearest.
 * Same algorithm as legacy closest_reference (strict "<" so earlier segments
 * win ties).
 */
export function closestReference(x: ArrayLike<number>, z: ArrayLike<number>, c: Corners): ReferenceResult {
  const n = x.length
  const dist = new Float64Array(n)
  const signed = new Float64Array(n)
  const nearestX = new Float64Array(n)
  const nearestZ = new Float64Array(n)
  const segment = new Int8Array(n)
  for (let k = 0; k < n; k++) {
    const px = x[k]!, pz = z[k]!
    let best = Infinity
    let bx = Number.NaN, bz = Number.NaN, bs = -1
    for (let i = 0; i < 4; i++) {
      const a = c[i]!, b = c[(i + 1) % 4]!
      const vx = b[0] - a[0], vz = b[1] - a[1]
      let u = ((px - a[0]) * vx + (pz - a[1]) * vz) / (vx * vx + vz * vz)
      u = u < 0 ? 0 : u > 1 ? 1 : u
      const qx = a[0] + u * vx, qz = a[1] + u * vz
      const sq = (px - qx) ** 2 + (pz - qz) ** 2
      if (sq < best) {
        best = sq
        bx = qx
        bz = qz
        bs = i
      }
    }
    const d = Math.sqrt(best)
    dist[k] = d
    signed[k] = Number.isFinite(px) && Number.isFinite(pz) ? (insideConvex(c, px, pz) ? -d : d) : Number.NaN
    nearestX[k] = bx
    nearestZ[k] = bz
    segment[k] = bs
  }
  return { dist, signed, nearestX, nearestZ, segment }
}

/** Single-point variant used by the scene each frame. */
export function nearestOnTrack(c: Corners, px: number, pz: number, out: { x: number; z: number; d: number }) {
  let best = Infinity
  for (let i = 0; i < 4; i++) {
    const a = c[i]!, b = c[(i + 1) % 4]!
    const vx = b[0] - a[0], vz = b[1] - a[1]
    let u = ((px - a[0]) * vx + (pz - a[1]) * vz) / (vx * vx + vz * vz)
    u = u < 0 ? 0 : u > 1 ? 1 : u
    const qx = a[0] + u * vx, qz = a[1] + u * vz
    const sq = (px - qx) ** 2 + (pz - qz) ** 2
    if (sq < best) {
      best = sq
      out.x = qx
      out.z = qz
    }
  }
  out.d = Math.sqrt(best)
  return out
}

/* ---------- Track configuration JSON (local save / load) ---------- */

export const TRACK_FILE_KIND = 'labchase-track'

export interface TrackFile {
  kind: typeof TRACK_FILE_KIND
  version: 1
  frame: 'Corner0-relative'
  units: 'm'
  source: TrackSource
  corners: { label: string; x: number; z: number }[]
  note?: string
  savedAt?: string
}

export function trackToJson(t: TrackConfig): string {
  const file: TrackFile = {
    kind: TRACK_FILE_KIND,
    version: 1,
    frame: 'Corner0-relative',
    units: 'm',
    source: t.source,
    corners: t.corners.map(([x, z], i) => ({ label: `Corner${i}`, x, z })),
    note: t.note,
    savedAt: new Date().toISOString(),
  }
  return JSON.stringify(file, null, 2)
}

/**
 * Accepts the TrackFile format, or a bare {corners: [[x,z],...]} / [[x,z],...].
 * Corners identical to the LabChase track are 'canonical'; anything else is a
 * 'custom' per-session override.
 */
export function trackFromJson(text: string): TrackConfig {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new TrackError('This file is not valid JSON.')
  }
  const obj = (Array.isArray(data) ? { corners: data } : data) as Record<string, unknown>
  const raw = obj?.corners
  if (!Array.isArray(raw)) throw new TrackError('Track JSON needs a "corners" array of four points.')
  const corners: Corners = raw.map((p: unknown) => {
    if (Array.isArray(p)) return [Number(p[0]), Number(p[1])] as [number, number]
    const o = p as Record<string, unknown>
    return [Number(o?.x), Number(o?.z)] as [number, number]
  })
  if (obj.source === 'demo') throw new TrackError('This is a saved demo track (24 × 8). Demo tracks are no longer used; the LabChase track is built in.')
  const valid = validateCorners(corners)
  const source: TrackSource = isCanonicalCorners(valid) ? 'canonical' : 'custom'
  return { corners: valid, source, note: typeof obj.note === 'string' ? obj.note : undefined }
}
