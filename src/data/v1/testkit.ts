/**
 * Test helpers: build small labchase_replay_v1 CSVs by hand. Columns follow
 * the schema order; anything not given is an empty (unavailable) cell.
 */
import { COLUMNS, SCHEMA_V1, type FileKind } from './schema'
import type { V1FileInput } from './session'

export type Row = Record<string, string | number | boolean | undefined>

export function csv(kind: FileKind, rows: Row[], opts: { session?: string; drop?: string[] } = {}): string {
  const cols = Object.keys(COLUMNS[kind]).filter((c) => !opts.drop?.includes(c))
  const lines = [cols.join(',')]
  for (const r of rows) {
    const full: Row = { schema: SCHEMA_V1, session_id: opts.session ?? 'S1', ...r }
    lines.push(cols.map((c) => (full[c] === undefined ? '' : String(full[c]))).join(','))
  }
  return lines.join('\n') + '\n'
}

export const file = (kind: FileKind, text: string, fileName?: string): V1FileInput => ({ kind, text, fileName: fileName ?? `${kind}.csv`, byteSize: text.length })

/** A straight walk along +X at 1 m/s, 50 Hz, identity rotations, Corner0 at the world origin. */
export function walkSamples(n: number, opts: { lapId?: (i: number) => number; dt?: (i: number) => number; extra?: (i: number) => Row } = {}): Row[] {
  const rows: Row[] = []
  let t = 0
  for (let i = 0; i < n; i++) {
    if (i) t += opts.dt ? opts.dt(i) : 0.02
    const x = 1 + t
    rows.push({
      lap_id: opts.lapId ? opts.lapId(i) : 1,
      sample_index: i,
      elapsed_s: Number(t.toFixed(6)),
      unity_frame: i,
      lap_running: 'true',
      tracking_state: 'tracked',
      head_world_x: x, head_world_y: 1.6, head_world_z: 0.5,
      head_world_qx: 0, head_world_qy: 0, head_world_qz: 0, head_world_qw: 1,
      head_corner0_x: x, head_corner0_y: 1.6, head_corner0_z: 0.5,
      head_corner0_qx: 0, head_corner0_qy: 0, head_corner0_qz: 0, head_corner0_qw: 1,
      capsule_corner0_x: x + 2, capsule_corner0_y: 1.1, capsule_corner0_z: 0,
      capsule_corner0_qx: 0, capsule_corner0_qy: 0.7071068, capsule_corner0_qz: 0, capsule_corner0_qw: 0.7071068,
      corner0_world_x: 0, corner0_world_y: 0, corner0_world_z: 0,
      corner0_world_qx: 0, corner0_world_qy: 0, corner0_world_qz: 0, corner0_world_qw: 1,
      corner0_world_scale_x: 1, corner0_world_scale_y: 1, corner0_world_scale_z: 1,
      head_capsule_distance_m: 2.1,
      overlay_enabled: 'false',
      overlay_gameobject_active: 'false',
      overlay_flashing: 'false',
      ...(opts.extra ? opts.extra(i) : {}),
    })
  }
  return rows
}

export function rectCorners(lapId: number, w: number, d: number, t = 0, extra: Row = {}): Row[] {
  const c = [
    [0, 0, 0],
    [0, 0, d],
    [w, 0, d],
    [w, 0, 0],
  ]
  return c.map(([x, y, z], i) => ({
    lap_id: lapId,
    elapsed_s: t,
    corner_index: i,
    corner_name: `Corner${i}`,
    corner0_local_x: x!, corner0_local_y: y!, corner0_local_z: z!,
    world_x: x!, world_y: y!, world_z: z!,
    corner0_world_x: 0, corner0_world_y: 0, corner0_world_z: 0,
    corner0_world_qx: 0, corner0_world_qy: 0, corner0_world_qz: 0, corner0_world_qw: 1,
    corner0_world_scale_x: 1, corner0_world_scale_y: 1, corner0_world_scale_z: 1,
    capsule_start_corner0_x: 2.4384, capsule_start_corner0_y: 1.1, capsule_start_corner0_z: 0,
    ...extra,
  }))
}
