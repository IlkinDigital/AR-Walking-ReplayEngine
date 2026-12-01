import Papa from 'papaparse'
import type { LapModel } from '../state/lapModel'
import { buildV1LapModel } from '../state/lapModelV1'
import { finiteStats } from './numeric'
import { stepAt } from './v1/overlay'
import type { V1Session } from './v1/session'
import { SCHEMA_V1 } from './v1/schema'

const r = (v: number, d = 6) => (Number.isFinite(v) ? Number(v.toFixed(d)) : '')
const tri = (v: number) => (v === 1 ? 'true' : v === 0 ? 'false' : '')

/**
 * One row per recorded sample of the lap. Recorded columns keep their v1
 * names; anything computed by this app is prefixed `derived_`. Nothing
 * simulated is exported.
 */
export function lapToCsvV1(m: LapModel): string {
  const v = m.v1!
  const rows = []
  for (let i = 0; i < m.n; i++) {
    const st = v.sessionT[i]!
    const row: Record<string, string | number> = {
      csv_line: m.line[i]!,
      elapsed_s: r(st),
      lap_time_s: r(m.t[i]!),
      lap_id: v.lap.lapId,
      tracking_state: v.tracking[i] === 0 ? 'tracked' : v.tracking[i] === 1 ? 'not_tracked' : 'unknown',
      head_corner0_x: r(m.x[i]!),
      head_corner0_y: r(m.y[i]!),
      head_corner0_z: r(m.z[i]!),
      head_corner0_qx: r(m.quaternion?.[i * 4] ?? Number.NaN),
      head_corner0_qy: r(m.quaternion?.[i * 4 + 1] ?? Number.NaN),
      head_corner0_qz: r(m.quaternion?.[i * 4 + 2] ?? Number.NaN),
      head_corner0_qw: r(m.quaternion?.[i * 4 + 3] ?? Number.NaN),
      capsule_corner0_x: r(v.capsule?.x[i] ?? Number.NaN),
      capsule_corner0_y: r(v.capsule?.y[i] ?? Number.NaN),
      capsule_corner0_z: r(v.capsule?.z[i] ?? Number.NaN),
      capsule_measured_speed_mps: r(v.capsuleSpeed[i]!),
      capsule_waypoint_index: r(v.waypoint[i]!, 0),
      head_capsule_distance_m: r(m.distance![i]!),
      target_relative_yaw_deg: r(v.targetYaw[i]!),
      target_relative_pitch_deg: r(v.targetPitch[i]!),
      overlay_enabled_events: tri(stepAt(v.overlay.enabled, st)),
      overlay_gameobject_active_events: tri(stepAt(v.overlay.active, st)),
      overlay_flashing_events: tri(stepAt(v.overlay.flashing, st)),
      overlay_config: m.configIndex[i]! >= 0 ? v.configs[m.configIndex[i]!]!.label : '',
      derived_head_speed_xz_mps: r(m.kinematics.speed[i]!),
      derived_head_yaw_deg: r(v.headEuler.yaw[i]!),
      derived_head_pitch_deg: r(v.headEuler.pitch[i]!),
      derived_head_roll_deg: r(v.headEuler.roll[i]!),
      derived_head_turn_rate_dps: r(v.angularSpeed[i]!),
      derived_route_distance_xz_m: r(m.reference?.dist[i] ?? Number.NaN),
      derived_centerline_deviation_xz_m: r(v.centerlineDev?.[i] ?? Number.NaN),
      derived_inside_lane: v.insideLane ? (v.insideLane[i] === 1 ? 1 : v.insideLane[i] === 0 ? 0 : '') : '',
    }
    if (v.session.synthetic) row.synthetic_demo = 1
    rows.push(row)
  }
  return Papa.unparse(rows)
}

export function sessionSummaryV1(s: V1Session) {
  return {
    generator: { app: 'LabChase Replay Studio', schema: SCHEMA_V1, exportedAt: new Date().toISOString() },
    synthetic: s.synthetic,
    sessionId: s.sessionId,
    files: s.files,
    timeBase: { name: 'elapsed_s', firstS: s.t0, lastS: s.t1, effectiveHz: s.samples.stats.effectiveHz, medianDtS: s.samples.stats.medianDtS, gaps: s.samples.stats.gaps, maxGapS: s.samples.stats.maxGapS },
    coordinateSystem: { frame: 'Corner0-relative (as recorded)', unityHandedness: 'left', threeJsMapping: 'position (x, y, -z), quaternion (-x, -y, z, w)' },
    overlay: {
      source: s.overlay.source,
      note: 'Unity GameObject state changes, not measured photon onset. PHOTON_COMMAND snapshots are not applied.',
      initialFrom: s.overlay.initialFrom,
      crossCheck: s.overlay.crossCheck,
      configurations: s.configs.map((c) => ({ label: c.label, fov: c.fov, aspectRaw: c.aspectRaw, orientation: c.orientation, eye: c.eye, screen: c.screen, flashPeriodS: c.periodS })),
    },
    laps: s.laps.map((lap) => {
      const m = buildV1LapModel(s, lap)
      const v = m.v1!
      return {
        lapId: lap.lapId,
        part: lap.part,
        status: lap.status,
        endValue: lap.endValue,
        startedS: lap.startedS,
        endedS: lap.endedS,
        segmentS: [lap.t0, lap.t1],
        samples: m.n,
        effectiveHz: m.n > 1 ? (m.n - 1) / (v.sessionT[m.n - 1]! - v.sessionT[0]!) : null,
        trackingLossS: v.trackingLoss.reduce((a, [p, q]) => a + q - p, 0),
        sampleGapsLapS: m.gaps,
        geometry: v.geometry ? { from: v.geometryFrom, snapshotLap: m.track?.lapId, cornersCorner0: v.geometry.corners.map((c) => ({ name: c.name, local: c.local })), edgesM: v.geometry.sides, capsuleStart: v.geometry.capsuleStart, issues: v.geometry.issues } : { from: v.geometryFrom },
        trackMovedDuringLap: v.trackMove,
        overlay: {
          enabledS: m.overlay.activeS,
          enabledIntervalsLapS: v.overlay.enabledIntervals,
          configurationSegmentsLapS: v.overlay.configSegments.map((c) => ({ ...c, label: c.config >= 0 ? s.configs[c.config]!.label : null })),
          gameObjectToggles: v.overlay.toggles,
          mixed: v.overlay.configsInLap.length > 1,
        },
        derived: {
          headSpeedMps: finiteStats(m.kinematics.speed),
          routeDistanceM: m.reference ? finiteStats(m.reference.dist) : null,
          centerlineDeviationM: v.centerlineDev ? finiteStats(v.centerlineDev) : null,
          note: 'Route distance is to the capsule waypoint rectangle and is not necessarily lane deviation.',
        },
      }
    }),
    messages: s.messages,
  }
}
