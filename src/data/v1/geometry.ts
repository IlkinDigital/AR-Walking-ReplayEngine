/**
 * Runtime track geometry (corners.csv) and walking-centerline colliders
 * (centerline_colliders.csv), per lap, in the Corner0-relative frame.
 *
 * Nothing here falls back to hard-coded coordinates. A lap without a complete
 * corner snapshot has `complete = false`; a collider that cannot be rebuilt
 * from its recorded metadata is listed with the reason and is not drawn.
 */
import type { QcMessage } from '../types'
import { inverseTransformPoint, isFiniteQuat, normalize, quatLength, rotate, transformPoint, type Pose, type Quat, type Vec3 } from '../../geometry/quat'
import { boolCol, numCol, strCol, type Table } from './table'

export interface RecordedCorner {
  index: number
  name: string
  /** Corner0-relative position, as recorded (corner0_local_*). Never re-offset. */
  local: Vec3
  world: Vec3
  line: number
}

export interface LapGeometry {
  lapId: number
  /** Session elapsed_s of the snapshot (taken at lap start). */
  t: number
  corners: RecordedCorner[]
  /** Exactly four finite corners with indices 0..3. */
  complete: boolean
  corner0Pose: Pose | null
  capsuleStart: Vec3 | null
  /** Horizontal edge lengths C0→C1, C1→C2, C2→C3, C3→C0 (metres in Corner0 units). */
  sides: number[] | null
  maxAngleError: number
  issues: string[]
}

const finite3 = (v: Vec3) => v.every(Number.isFinite)
const dist3 = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

function poseAt(t: Table, prefix: string, i: number): Pose | null {
  const p: Vec3 = [numCol(t, `${prefix}_x`)[i]!, numCol(t, `${prefix}_y`)[i]!, numCol(t, `${prefix}_z`)[i]!]
  const q: Quat = [numCol(t, `${prefix}_qx`)[i]!, numCol(t, `${prefix}_qy`)[i]!, numCol(t, `${prefix}_qz`)[i]!, numCol(t, `${prefix}_qw`)[i]!]
  const s: Vec3 = [numCol(t, `${prefix}_scale_x`)[i]!, numCol(t, `${prefix}_scale_y`)[i]!, numCol(t, `${prefix}_scale_z`)[i]!]
  if (!finite3(p) || !isFiniteQuat(q) || !(quatLength(q) > 1e-6)) return null
  return { position: p, rotation: normalize(q), scale: finite3(s) ? s : [Number.NaN, Number.NaN, Number.NaN] }
}

export const isUnitScale = (s: Vec3, tol = 1e-3) => s.every((v) => Math.abs(v - 1) <= tol)
export const isUniformScale = (s: Vec3, tol = 1e-4) => finite3(s) && Math.abs(s[0] - s[1]) <= tol * Math.abs(s[0]) && Math.abs(s[0] - s[2]) <= tol * Math.abs(s[0])

/** Edge lengths and the largest deviation from 90° of a 4-corner XZ loop. */
export function quadFacts(c: [number, number][]) {
  const sides = [0, 1, 2, 3].map((i) => Math.hypot(c[(i + 1) % 4]![0] - c[i]![0], c[(i + 1) % 4]![1] - c[i]![1]))
  const angles = [0, 1, 2, 3].map((i) => {
    const p = c[(i + 3) % 4]!, q = c[i]!, r = c[(i + 1) % 4]!
    const ux = p[0] - q[0], uz = p[1] - q[1], vx = r[0] - q[0], vz = r[1] - q[1]
    const cos = (ux * vx + uz * vz) / (Math.hypot(ux, uz) * Math.hypot(vx, vz))
    return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI
  })
  const cross = [0, 1, 2, 3].map((i) => {
    const a = c[i]!, b = c[(i + 1) % 4]!, d = c[(i + 2) % 4]!
    return (b[0] - a[0]) * (d[1] - b[1]) - (b[1] - a[1]) * (d[0] - b[0])
  })
  const convex = Math.max(...cross) * Math.min(...cross) > 0
  return { sides, maxAngleError: Math.max(...angles.map((a) => Math.abs(a - 90))), convex }
}

export function buildLapGeometries(t: Table | null, messages: QcMessage[]): Map<number, LapGeometry> {
  const out = new Map<number, LapGeometry>()
  if (!t) return out
  const lap = numCol(t, 'lap_id')
  const byLap = new Map<number, number[]>()
  for (let i = 0; i < t.n; i++) {
    const id = lap[i]!
    if (!Number.isInteger(id)) continue
    const rows = byLap.get(id) ?? []
    rows.push(i)
    byLap.set(id, rows)
  }
  const idx = numCol(t, 'corner_index')
  const names = strCol(t, 'corner_name')
  const lx = numCol(t, 'corner0_local_x'), ly = numCol(t, 'corner0_local_y'), lz = numCol(t, 'corner0_local_z')
  const wx = numCol(t, 'world_x'), wy = numCol(t, 'world_y'), wz = numCol(t, 'world_z')
  const sx = numCol(t, 'capsule_start_corner0_x'), sy = numCol(t, 'capsule_start_corner0_y'), sz = numCol(t, 'capsule_start_corner0_z')
  const e = numCol(t, 'elapsed_s')

  for (const [lapId, rows] of byLap) {
    const issues: string[] = []
    const seen = new Map<number, RecordedCorner>()
    for (const i of rows) {
      const k = idx[i]!
      if (!Number.isInteger(k)) {
        issues.push(`a corner row without a valid corner_index (line ${t.line[i]})`)
        continue
      }
      if (seen.has(k)) {
        issues.push(`corner_index ${k} recorded more than once; the first record is used`)
        continue
      }
      seen.set(k, { index: k, name: names[i] || `Corner${k}`, local: [lx[i]!, ly[i]!, lz[i]!], world: [wx[i]!, wy[i]!, wz[i]!], line: t.line[i]! })
    }
    const corners = [...seen.values()].sort((a, b) => a.index - b.index)
    const indicesOk = corners.length === 4 && corners.every((c, j) => c.index === j)
    const finiteOk = corners.every((c) => finite3(c.local))
    if (corners.length !== 4) issues.push(`${corners.length} of 4 corner records`)
    else if (!indicesOk) issues.push(`corner indices are ${corners.map((c) => c.index).join(', ')}, not 0–3`)
    if (!finiteOk) issues.push('a corner has missing Corner0-relative coordinates')
    const complete = indicesOk && finiteOk

    const first = rows[0]!
    const pose = poseAt(t, 'corner0_world', first)
    for (const i of rows.slice(1)) {
      const p = poseAt(t, 'corner0_world', i)
      if (pose && p && dist3(pose.position, p.position) > 1e-4) {
        issues.push('Corner0 world pose differs between corner rows of the same snapshot')
        break
      }
    }
    if (pose && finite3(pose.scale) && !isUnitScale(pose.scale)) {
      issues.push(`Corner0 world scale is (${pose.scale.map((v) => v.toFixed(3)).join(', ')}), not 1: Corner0-relative units are scaled local units, not metres`)
    }
    const c0 = corners.find((c) => c.index === 0)
    if (c0 && finite3(c0.local) && Math.hypot(...c0.local) > 0.01) {
      issues.push(`Corner0 is recorded at (${c0.local.map((v) => v.toFixed(3)).join(', ')}) rather than the origin`)
    }
    // Frame consistency: Corner0 pose · local should reproduce the recorded world position.
    if (pose && finite3(pose.scale)) {
      let worst = 0
      for (const c of corners) if (finite3(c.world) && finite3(c.local)) worst = Math.max(worst, dist3(transformPoint(pose, c.local), c.world))
      if (worst > 0.02) issues.push(`recorded world corners differ from Corner0 pose × local corners by up to ${worst.toFixed(3)} m (coordinate frames inconsistent)`)
    }

    let sides: number[] | null = null
    let maxAngleError = Number.NaN
    if (complete) {
      const f = quadFacts(corners.map((c) => [c.local[0], c.local[2]] as [number, number]))
      sides = f.sides
      maxAngleError = f.maxAngleError
      if (!f.convex) issues.push('corners do not form a simple convex quadrilateral in index order')
      else if (f.maxAngleError > 3) issues.push(`corners are ${f.maxAngleError.toFixed(1)}° from rectangular`)
    }
    const capsuleStart: Vec3 = [sx[first]!, sy[first]!, sz[first]!]
    const geom: LapGeometry = {
      lapId,
      t: e[first]!,
      corners,
      complete,
      corner0Pose: pose,
      capsuleStart: finite3(capsuleStart) ? capsuleStart : null,
      sides,
      maxAngleError,
      issues,
    }
    out.set(lapId, geom)
    for (const msg of issues) {
      messages.push({ level: complete ? 'warn' : 'error', code: 'corners.issue', file: t.fileName, text: `Lap ${lapId} corners: ${msg}.` })
    }
  }
  return out
}

/* ---------- centerline colliders ---------- */

export interface ColliderRecord {
  segmentIndex: number
  name: string
  type: string
  enabled: -1 | 0 | 1
  position: Vec3
  rotation: Quat
  lossyScale: Vec3
  boxCenter: Vec3
  boxSize: Vec3
  line: number
}

/** A BoxCollider rebuilt in the Corner0-relative frame. */
export interface ReconstructedBox {
  segmentIndex: number
  name: string
  enabled: -1 | 0 | 1
  center: Vec3
  /** Box local axes in the Corner0 frame (unit). */
  axes: [Vec3, Vec3, Vec3]
  half: Vec3
  /** Horizontal footprint (4 x,z points at the centre height). */
  footprint: [number, number][]
  /** Long horizontal axis through the centre: the reconstructed centerline. */
  a: Vec3
  b: Vec3
  /** Short horizontal extent (lane width). */
  width: number
}

export interface ColliderSet {
  lapId: number
  t: number
  records: ColliderRecord[]
  boxes: ReconstructedBox[]
  /** Records that were not drawn, with the reason. */
  skipped: { record: ColliderRecord; reason: string }[]
  /** True when every enabled collider could be rebuilt. */
  reconstructable: boolean
  notes: string[]
}

export const isBoxCollider = (type: string) => /^(box|boxcollider|unityengine\.boxcollider)$/i.test(type.trim())

/**
 * Rebuild one BoxCollider. Size and centre are in the collider's local space;
 * its world size is size ⊙ lossyScale, converted to Corner0 units by dividing
 * by Corner0's (uniform) scale. Returns a reason string if it cannot be done
 * from the recorded metadata alone.
 */
export function reconstructBox(r: ColliderRecord, corner0Scale: Vec3 | null): ReconstructedBox | string {
  if (!isBoxCollider(r.type)) return `${r.type || 'unknown'} collider: only BoxCollider geometry is recorded`
  if (!finite3(r.position) || !isFiniteQuat(r.rotation)) return 'missing Corner0-relative position or rotation'
  if (!finite3(r.boxCenter) || !finite3(r.boxSize)) return 'missing box_center or box_size'
  if (!finite3(r.lossyScale)) return 'missing world_lossy_scale'
  if (!corner0Scale || !finite3(corner0Scale)) return 'Corner0 scale unknown, so world size cannot be expressed in Corner0 units'
  if (!isUniformScale(corner0Scale)) return 'Corner0 has non-uniform scale; box size in Corner0 units is ambiguous'
  const s0 = corner0Scale[0]
  const q = normalize(r.rotation)
  const k: Vec3 = [r.lossyScale[0] / s0, r.lossyScale[1] / s0, r.lossyScale[2] / s0]
  const off = rotate(q, [r.boxCenter[0] * k[0], r.boxCenter[1] * k[1], r.boxCenter[2] * k[2]])
  const center: Vec3 = [r.position[0] + off[0], r.position[1] + off[1], r.position[2] + off[2]]
  const axes: [Vec3, Vec3, Vec3] = [rotate(q, [1, 0, 0]), rotate(q, [0, 1, 0]), rotate(q, [0, 0, 1])]
  const half: Vec3 = [Math.abs(r.boxSize[0] * k[0]) / 2, Math.abs(r.boxSize[1] * k[1]) / 2, Math.abs(r.boxSize[2] * k[2]) / 2]
  // The two most horizontal axes span the footprint.
  const order = [0, 1, 2].sort((i, j) => Math.abs(axes[i]![1]) - Math.abs(axes[j]![1]))
  const h1 = order[0]!, h2 = order[1]!
  if (Math.abs(axes[h2]![1]) > 0.2) return 'collider is tilted more than ~12° from horizontal'
  const longAx = half[h1]! >= half[h2]! ? h1 : h2
  const shortAx = longAx === h1 ? h2 : h1
  if (half[longAx]! < 1.5 * half[shortAx]!) return 'box is not elongated, so its centerline direction is ambiguous'
  const u = axes[longAx]!, v = axes[shortAx]!
  const hl = half[longAx]!, hs = half[shortAx]!
  const flat = (x: Vec3) => {
    const l = Math.hypot(x[0], x[2]) || 1
    return [x[0] / l, x[2] / l] as [number, number]
  }
  const [ux, uz] = flat(u)
  const [vx, vz] = flat(v)
  const footprint: [number, number][] = [
    [center[0] + ux * hl + vx * hs, center[2] + uz * hl + vz * hs],
    [center[0] + ux * hl - vx * hs, center[2] + uz * hl - vz * hs],
    [center[0] - ux * hl - vx * hs, center[2] - uz * hl - vz * hs],
    [center[0] - ux * hl + vx * hs, center[2] - uz * hl + vz * hs],
  ]
  return {
    segmentIndex: r.segmentIndex,
    name: r.name,
    enabled: r.enabled,
    center,
    axes,
    half,
    footprint,
    a: [center[0] - ux * hl, center[1], center[2] - uz * hl],
    b: [center[0] + ux * hl, center[1], center[2] + uz * hl],
    width: 2 * hs,
  }
}

export function buildColliderSets(t: Table | null, corner0ScaleForLap: (lapId: number) => Vec3 | null, messages: QcMessage[]): Map<number, ColliderSet> {
  const out = new Map<number, ColliderSet>()
  if (!t) return out
  const lap = numCol(t, 'lap_id')
  const seg = numCol(t, 'segment_index')
  const name = strCol(t, 'name')
  const type = strCol(t, 'collider_type')
  const enabled = boolCol(t, 'enabled')
  const e = numCol(t, 'elapsed_s')
  const v = (p: string, i: number): Vec3 => [numCol(t, `${p}_x`)[i]!, numCol(t, `${p}_y`)[i]!, numCol(t, `${p}_z`)[i]!]
  const byLap = new Map<number, number[]>()
  for (let i = 0; i < t.n; i++) {
    if (!Number.isInteger(lap[i]!)) continue
    const rows = byLap.get(lap[i]!) ?? []
    rows.push(i)
    byLap.set(lap[i]!, rows)
  }
  for (const [lapId, rows] of byLap) {
    const records: ColliderRecord[] = rows.map((i) => ({
      segmentIndex: seg[i]!,
      name: name[i]!,
      type: type[i]!,
      enabled: enabled[i]! as -1 | 0 | 1,
      position: v('position_corner0', i),
      rotation: [numCol(t, 'rotation_corner0_qx')[i]!, numCol(t, 'rotation_corner0_qy')[i]!, numCol(t, 'rotation_corner0_qz')[i]!, numCol(t, 'rotation_corner0_qw')[i]!],
      lossyScale: v('world_lossy_scale', i),
      boxCenter: v('box_center', i),
      boxSize: v('box_size', i),
      line: t.line[i]!,
    }))
    records.sort((a, b) => a.segmentIndex - b.segmentIndex)
    const scale = corner0ScaleForLap(lapId)
    const boxes: ReconstructedBox[] = []
    const skipped: ColliderSet['skipped'] = []
    for (const r of records) {
      const b = reconstructBox(r, scale)
      if (typeof b === 'string') skipped.push({ record: r, reason: b })
      else boxes.push(b)
    }
    const notes: string[] = []
    const enabledSkipped = skipped.filter((s) => s.record.enabled !== 0)
    if (enabledSkipped.length) notes.push(`${enabledSkipped.length} enabled collider${enabledSkipped.length > 1 ? 's' : ''} could not be reconstructed; the centerline there is not drawn`)
    if (records.some((r) => r.enabled === 0)) notes.push('disabled colliders are drawn faintly and excluded from centerline deviation')
    const set: ColliderSet = { lapId, t: e[rows[0]!]!, records, boxes, skipped, reconstructable: boxes.length > 0 && enabledSkipped.length === 0, notes }
    out.set(lapId, set)
    if (enabledSkipped.length) {
      messages.push({ level: 'warn', code: 'colliders.unreconstructable', file: t.fileName, text: `Lap ${lapId}: ${enabledSkipped.length} centerline collider${enabledSkipped.length > 1 ? 's' : ''} cannot be reconstructed (${[...new Set(enabledSkipped.map((s) => s.reason))].join('; ')}).` })
    }
  }
  return out
}

/** Expresses a world point in the Corner0 frame of a snapshot (used for cross-checks). */
export const worldToCorner0 = (pose: Pose, world: Vec3): Vec3 => inverseTransformPoint(pose, world)
