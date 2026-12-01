import Papa from 'papaparse'
import type { LapModel } from '../state/lapModel'
import { buildLapModel } from '../state/lapModel'
import type { AlignedTarget, Lap, QcMessage, Session, TrackConfig } from './types'
import { formatClock } from './clock'
import { COORDINATE_SYSTEM, NO_ALIGNMENT, type Alignment } from '../geometry/coordinates'

const VERSION = '0.1.0'

const r = (v: number, d = 6) => (Number.isFinite(v) ? Number(v.toFixed(d)) : '')

/**
 * One row per recorded sample of the lap. Only recorded and computed values
 * are exported; the simulated capsule never is.
 */
export function lapToCsv(m: LapModel, session: Session, track: TrackConfig | null): string {
  const rows = []
  for (let i = 0; i < m.n; i++) {
    const k = m.i0 + i
    const cfg = m.configIndex[i]! >= 0 ? session.overlay.configs[m.configIndex[i]!]!.label : ''
    const ev = session.overlay.events.find((e) => e.sampleIndex === k)
    const row: Record<string, string | number> = {
      csv_line: m.line[i]!,
      Time: session.timeText[k]!,
      quest_clock: formatClock(m.clockS[i]!),
      lap_time_s: r(m.t[i]!),
      'Position.x': r(m.x[i]!),
      'Position.y': r(m.y[i]!),
      'Position.z': r(m.z[i]!),
      overlay_state: m.state[i] === 1 ? 'on' : m.state[i] === 0 ? 'off' : 'unknown',
      overlay_uncertain: m.uncertain[i] ? 1 : 0,
      overlay_config: cfg,
      overlay_event_raw: ev ? ev.raw : '',
    }
    if (m.distance) row.Distance = r(m.distance[i]!)
    if (m.legacyDeviation) row.Deviation_legacy = r(m.legacyDeviation[i]!)
    if (m.pitch) row.Pitch_as_logged = r(m.pitch[i]!)
    if (m.yaw) row.Yaw_as_logged = r(m.yaw[i]!)
    if (m.roll) row.Roll_as_logged = r(m.roll[i]!)
    // Derived from recorded positions (horizontal, local linear fit), not logged by Unity.
    row.derived_speed_xz_mps = r(m.kinematics.speed[i]!)
    row.derived_accel_tangential_mps2 = r(m.kinematics.accel[i]!)
    if (m.reference && track) {
      row.ref_deviation_xz = r(m.reference.dist[i]!)
      row.ref_signed_xz = r(m.reference.signed[i]!)
      row.ref_nearest_x = r(m.reference.nearestX[i]!)
      row.ref_nearest_z = r(m.reference.nearestZ[i]!)
      row.ref_track_source = track.source
    }
    // Diagnostic alignment columns are separate and prefixed; raw columns above are untouched.
    if (m.view.aligned) {
      row.diag_aligned_x = r(m.view.x[i]!)
      row.diag_aligned_z = r(m.view.z[i]!)
      if (m.alignedReference) row.diag_aligned_deviation_xz = r(m.alignedReference.dist[i]!)
    }
    if (m.target) {
      row.target_x_recorded = r(m.target.x[i]!)
      row.target_y_recorded = r(m.target.y[i]!)
      row.target_z_recorded = r(m.target.z[i]!)
    }
    if (session.source.synthetic) row.synthetic_demo = 1
    rows.push(row)
  }
  return Papa.unparse(rows)
}

export function sessionSummary(session: Session, laps: Lap[], lapWarnings: QcMessage[], track: TrackConfig | null, target: AlignedTarget | null, alignment: Alignment = NO_ALIGNMENT) {
  return {
    generator: { app: 'LabChase Replay Studio', version: VERSION, exportedAt: new Date().toISOString() },
    synthetic: session.source.synthetic,
    source: { fileName: session.source.fileName, bytes: session.source.byteSize, samples: session.n, header: session.header },
    coordinateSystem: { ...COORDINATE_SYSTEM, note: 'Quest positions are used exactly as recorded; no translation, rotation or scaling.' },
    diagnosticAlignment: alignment.enabled
      ? { ...alignment, pivot: 'Corner0', order: 'yaw then translate', note: 'Display-only diagnostic. Raw positions and deviation statistics are unaffected; aligned statistics are reported separately.' }
      : { enabled: false },
    timing: {
      firstClock: formatClock(session.clockS[0]!),
      lastClock: formatClock(session.clockS[session.n - 1]!),
      durationS: session.elapsedS[session.n - 1],
      medianDtS: session.stats.medianDtS,
      maxGapS: session.stats.maxGapS,
    },
    track: track ? { source: track.source, corners: track.corners, note: track.source === 'custom' ? 'Per-session override of the LabChase track.' : undefined } : null,
    capsule: target ? { origin: target.origin, label: target.label, coverage: target.coverage } : null,
    overlayConfigsSeen: session.overlay.configs.map((c) => c.label),
    overlayEvents: session.overlay.events.map((e) => ({ line: e.line, clock: e.clockS !== null ? formatClock(e.clockS) : null, raw: e.raw, kind: e.kind, onDroppedRow: e.onDroppedRow })),
    laps: laps.map((lap) => {
      const m = buildLapModel(session, lap, track, target, alignment)
      return {
        label: lap.label,
        complete: lap.complete,
        endReason: lap.endReason,
        csvLines: [m.line[0], m.line[m.n - 1]],
        samples: m.n,
        durationS: m.duration,
        overlay: {
          configuration: m.overlay.configuration,
          known: m.overlay.known,
          mixed: m.overlay.multiple,
          configHistory: m.overlay.configHistory,
          activeS: m.overlay.activeS,
          activeIntervalsLapS: m.overlay.intervals,
          unknownIntervalsLapS: m.overlay.unknownIntervals,
          uncertainIntervalsLapS: m.overlay.uncertainIntervals,
          eventsInLap: m.overlay.events,
          undecodedInLap: m.overlay.undecodedEvents,
          carriedIn: m.overlay.carriedIn ? { state: m.overlay.carriedIn.state ? 'on' : 'off', fromLine: m.overlay.carriedIn.event.line } : null,
        },
        horizontalDeviationRaw: m.refStats ? { trackSource: track!.source, units: 'm', mean: m.refStats.mean, rms: m.refStats.rms, p95: m.refStats.p95, max: m.refStats.max } : null,
        horizontalDeviationAlignedDiagnostic: m.alignedStats ? { mean: m.alignedStats.mean, rms: m.alignedStats.rms, p95: m.alignedStats.p95, max: m.alignedStats.max } : null,
        rawExtent: m.rawExtent,
        sampleGapsLapS: m.gaps,
        derivedSpeed: {
          note: 'Horizontal headset speed from a local linear fit of recorded X/Z position; not computed across gaps.',
          halfWindowS: m.kinematics.options.speedHalfWindowS,
          meanMps: m.speedStats.mean,
          p95Mps: m.speedStats.p95,
          maxMps: m.speedStats.max,
        },
      }
    }),
    warnings: [...session.warnings, ...lapWarnings, ...(target?.warnings ?? [])],
  }
}

/** Compose the WebGL frame with a provenance caption (labels drawn by the DOM are not in the WebGL image). */
export async function composeScreenshot(dataUrl: string, caption: string[], flags: string[]): Promise<Blob | null> {
  const img = new Image()
  img.src = dataUrl
  await img.decode()
  const pad = 14
  const lineH = 18
  const barH = pad * 2 + lineH * caption.length
  const canvas = document.createElement('canvas')
  canvas.width = img.width
  canvas.height = img.height + barH
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(img, 0, 0)
  ctx.fillStyle = '#161616'
  ctx.fillRect(0, img.height, canvas.width, barH)
  ctx.font = '600 13px "Roboto Variable", system-ui, sans-serif'
  ctx.fillStyle = '#ece6da'
  caption.forEach((t, i) => {
    ctx.font = `${i === 0 ? 600 : 400} 13px "Roboto Variable", system-ui, sans-serif`
    ctx.fillStyle = i === 0 ? '#f2f2f2' : '#a3a3a3'
    ctx.fillText(t, pad, img.height + pad + lineH * (i + 0.75))
  })
  if (flags.length) {
    ctx.font = '700 12px "Roboto Variable", system-ui, sans-serif'
    let x = canvas.width - pad
    for (const f of flags.slice().reverse()) {
      const w = ctx.measureText(f).width + 16
      x -= w
      ctx.fillStyle = '#f0b23e'
      ctx.fillRect(x, pad, w, 22)
      ctx.fillStyle = '#1a1206'
      ctx.fillText(f, x + 8, pad + 15)
      x -= 8
    }
  }
  return new Promise((res) => canvas.toBlob(res, 'image/png'))
}
