/**
 * Column contracts for the `labchase_replay_v1` four-file Quest export.
 *
 *   LabChaseReplay/<session_id>/samples.csv
 *                               events.csv
 *                               corners.csv
 *                               centerline_colliders.csv
 *
 * Every column is listed with its type. `required` columns must exist for the
 * file to be usable at all; every other listed column is EXPECTED and its
 * absence is reported as a validation warning, never silently zero-filled.
 * Empty cells are "unavailable" (NaN / unknown), not zero.
 */

export const SCHEMA_V1 = 'labchase_replay_v1'

export type ColType = 'num' | 'bool' | 'str'
export type FileKind = 'samples' | 'events' | 'corners' | 'colliders'

export const FILE_NAMES: Record<FileKind, string> = {
  samples: 'samples.csv',
  events: 'events.csv',
  corners: 'corners.csv',
  colliders: 'centerline_colliders.csv',
}

const xyz = (p: string): Record<string, ColType> => ({ [`${p}_x`]: 'num', [`${p}_y`]: 'num', [`${p}_z`]: 'num' })
const quat = (p: string): Record<string, ColType> => ({ [`${p}_qx`]: 'num', [`${p}_qy`]: 'num', [`${p}_qz`]: 'num', [`${p}_qw`]: 'num' })

const ID_COLUMNS = { schema: 'str', session_id: 'str', lap_id: 'num', elapsed_s: 'num', utc_iso: 'str' } as const

const OVERLAY_COLUMNS = {
  overlay_enabled: 'bool',
  overlay_gameobject_active: 'bool',
  overlay_flashing: 'bool',
  overlay_fov: 'num',
  overlay_aspect: 'str',
  overlay_eye: 'str',
  overlay_screen: 'str',
  overlay_flash_period_s: 'num',
} as const

export const SAMPLE_COLUMNS = {
  ...ID_COLUMNS,
  sample_index: 'num',
  unity_frame: 'num',
  sample_dt_s: 'num',
  lap_running: 'bool',
  tracking_state: 'str',
  ...xyz('head_world'),
  ...quat('head_world'),
  ...xyz('head_corner0'),
  ...quat('head_corner0'),
  ...xyz('capsule_world'),
  ...quat('capsule_world'),
  ...xyz('capsule_corner0'),
  ...quat('capsule_corner0'),
  ...xyz('corner0_world'),
  ...quat('corner0_world'),
  corner0_world_scale_x: 'num',
  corner0_world_scale_y: 'num',
  corner0_world_scale_z: 'num',
  capsule_measured_speed_mps: 'num',
  capsule_commanded_speed_mps: 'num',
  capsule_waypoint_index: 'num',
  capsule_returning_to_start: 'bool',
  ...xyz('target_face_world'),
  ...xyz('target_face_corner0'),
  head_capsule_distance_m: 'num',
  target_relative_yaw_deg: 'num',
  target_relative_pitch_deg: 'num',
  ...OVERLAY_COLUMNS,
} as Record<string, ColType>

export const EVENT_COLUMNS = {
  ...ID_COLUMNS,
  unity_frame: 'num',
  event_type: 'str',
  event_value: 'str',
  details: 'str',
  ...OVERLAY_COLUMNS,
} as Record<string, ColType>

export const CORNER_COLUMNS = {
  ...ID_COLUMNS,
  corner_index: 'num',
  corner_name: 'str',
  ...xyz('corner0_local'),
  ...xyz('world'),
  ...xyz('corner0_world'),
  ...quat('corner0_world'),
  corner0_world_scale_x: 'num',
  corner0_world_scale_y: 'num',
  corner0_world_scale_z: 'num',
  ...xyz('capsule_start_corner0'),
} as Record<string, ColType>

export const COLLIDER_COLUMNS = {
  ...ID_COLUMNS,
  segment_index: 'num',
  name: 'str',
  collider_type: 'str',
  enabled: 'bool',
  ...xyz('position_corner0'),
  rotation_corner0_qx: 'num',
  rotation_corner0_qy: 'num',
  rotation_corner0_qz: 'num',
  rotation_corner0_qw: 'num',
  world_lossy_scale_x: 'num',
  world_lossy_scale_y: 'num',
  world_lossy_scale_z: 'num',
  ...xyz('box_center'),
  ...xyz('box_size'),
} as Record<string, ColType>

export const COLUMNS: Record<FileKind, Record<string, ColType>> = {
  samples: SAMPLE_COLUMNS,
  events: EVENT_COLUMNS,
  corners: CORNER_COLUMNS,
  colliders: COLLIDER_COLUMNS,
}

/** Without these the file cannot be used. */
export const REQUIRED: Record<FileKind, string[]> = {
  samples: ['schema', 'session_id', 'lap_id', 'elapsed_s', 'head_corner0_x', 'head_corner0_y', 'head_corner0_z'],
  events: ['schema', 'session_id', 'lap_id', 'elapsed_s', 'event_type'],
  corners: ['schema', 'session_id', 'lap_id', 'corner_index', 'corner0_local_x', 'corner0_local_y', 'corner0_local_z'],
  colliders: ['schema', 'session_id', 'lap_id', 'segment_index', 'collider_type'],
}

/** Columns that identify a file kind from its header alone (filename is not trusted). */
export const SIGNATURE: Record<FileKind, string[]> = {
  samples: ['sample_index', 'head_corner0_x'],
  events: ['event_type', 'event_value'],
  corners: ['corner_index', 'corner0_local_x'],
  colliders: ['segment_index', 'collider_type'],
}

export const EVENT_TYPES = [
  'SESSION_STARTED',
  'SESSION_ENDED',
  'LAP_STARTED',
  'LAP_ENDED',
  'OVERLAY_SHOW',
  'OVERLAY_HIDE',
  'OVERLAY_VISIBILITY_TOGGLE',
  'FLASHING_STOPPED',
  'PHOTON_COMMAND',
  'CAPSULE_MATERIAL_VISIBILITY',
  'OVERLAY_ANGULAR_DIAGNOSTIC',
  'APPLICATION_PAUSED',
  'APPLICATION_RESUMED',
] as const
export type EventType = (typeof EVENT_TYPES)[number]

export const LAP_END_VALUES = ['completed', 'aborted_manual', 'aborted_restart', 'aborted_app_closed'] as const
export type LapEndValue = (typeof LAP_END_VALUES)[number]

export type TrackingState = 'tracked' | 'not_tracked' | 'unknown'
/** Encoded per sample: 0 tracked, 1 not tracked, 2 unknown/missing. */
export const TRACKING_CODE: Record<TrackingState, number> = { tracked: 0, not_tracked: 1, unknown: 2 }
