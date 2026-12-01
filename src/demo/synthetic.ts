/**
 * SYNTHETIC demo data generator. Everything here is invented to exercise the
 * viewer: it is NOT a recording, and nothing derived from it is a finding.
 * Deviation is random noise independent of overlay state on purpose, so the
 * demo cannot suggest an effect.
 *
 * The geometry comes from the shared track config (Corner0-relative metres):
 * the capsule starts at TRACK.capsuleStart and travels in TRACK.direction
 * (counter-clockwise: Corner0 → Corner3 → Corner2 → Corner1). The synthetic
 * participant starts at Corner0, about 2.4 m behind, with smooth lateral wander.
 *
 * Imports only the dependency-free trackConfig (with its .ts extension) so
 * scripts/write-fixtures.ts can run it with plain Node type stripping.
 */
import { TRACK, TRACK_XZ } from '../geometry/trackConfig.ts'

export interface SyntheticSession {
  questCsv: string
  targetCsv: string
  corners: [number, number][]
  questFileName: string
  targetFileName: string
}

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const QUEST_HEADER = 'Time,Distance,Corner,Flashing,Start/Stop,Position.x,Position.y,Position.z,Pitch,Yaw,Roll,Deviation'
const START_OFFSET = TRACK.capsuleStart.x

function clockText(abs: number): string {
  const day = ((abs % 86400) + 86400) % 86400
  const ms = Math.round(day * 1000)
  const h = Math.floor(ms / 3600000)
  const m = Math.floor((ms % 3600000) / 60000)
  const s = Math.floor((ms % 60000) / 1000)
  const f = ms % 1000
  const p = (v: number, w = 2) => String(v).padStart(w, '0')
  return `${p(h)}-${p(m)}-${p(s)}.${p(f, 3)}`
}

export function generateSyntheticSession(seed = 7): SyntheticSession {
  const rnd = mulberry32(seed)
  const corners: [number, number][] = TRACK_XZ.map((c) => [c[0], c[1]] as [number, number])
  // Corners in the experiment's travel order (TRACK.travelOrder), closed.
  const ordered = TRACK.travelOrder.map((id) => corners[TRACK.corners.findIndex((c) => c.id === id)]!)
  const loop: [number, number][] = [...ordered, ordered[0]!]
  const segLen = [0, 1, 2, 3].map((i) => Math.hypot(loop[i + 1]![0] - loop[i]![0], loop[i + 1]![1] - loop[i]![1]))
  const perimeter = segLen.reduce((a, b) => a + b, 0)
  const pointAt = (s: number): { x: number; z: number; nx: number; nz: number; seg: number } => {
    let r = ((s % perimeter) + perimeter) % perimeter
    for (let i = 0; i < 4; i++) {
      if (r <= segLen[i]! || i === 3) {
        const a = loop[i]!, b = loop[i + 1]!
        const u = Math.min(1, r / segLen[i]!)
        const dx = (b[0] - a[0]) / segLen[i]!, dz = (b[1] - a[1]) / segLen[i]!
        // Outward normal for this counter-clockwise loop (seen from above, +X right, +Z up).
        return { x: a[0] + u * (b[0] - a[0]), z: a[1] + u * (b[1] - a[1]), nx: dz, nz: -dx, seg: i }
      }
      r -= segLen[i]!
    }
    return { x: 0, z: 0, nx: 0, nz: 0, seg: 0 }
  }

  // Smooth pseudo-random signal from a few incommensurate sines.
  const smoothNoise = (phase: number[], freq: number[]) => (t: number) =>
    phase.reduce((acc, p, i) => acc + Math.sin(t * freq[i]! + p) / phase.length, 0)
  const latNoise = smoothNoise([rnd() * 6, rnd() * 6, rnd() * 6], [0.21, 0.47, 0.93])
  const leadNoise = smoothNoise([rnd() * 6, rnd() * 6], [0.17, 0.39])

  // Session plan (seconds since first sample).
  const plan = [
    { kind: 'idle', dur: 3.2 },
    { kind: 'lap', complete: true },
    { kind: 'idle', dur: 4.1 },
    { kind: 'lap', complete: true },
    { kind: 'idle', dur: 3.6 },
    { kind: 'lap', complete: false, cutoff: 26.5 },
  ] as const

  const t0Abs = 23 * 3600 + 58 * 60 + 40 // 23:58:40, so the session crosses midnight
  type Row = { t: number; x: number; y: number; z: number; marker: string; flashing: string; cx: number; cy: number; cz: number; seg: number; hx: number; hz: number }
  const rows: Row[] = []
  let t = 0
  let headX = 0, headZ = 0
  let headingX = 0, headingZ = 1
  const lapStarts: number[] = []

  const emit = (marker: string, cS: number, hS: number, lateral: number) => {
    const target = pointAt(hS)
    const tx = target.x + target.nx * lateral
    const tz = target.z + target.nz * lateral
    if (!rows.length) {
      headX = tx
      headZ = tz
    }
    const prevX = headX, prevZ = headZ
    // Critically damped follow rounds the corners like a person would.
    const k = 1 - Math.exp(-(1 / 19) / 0.32)
    headX += (tx - headX) * k
    headZ += (tz - headZ) * k
    const mvx = headX - prevX, mvz = headZ - prevZ
    const mv = Math.hypot(mvx, mvz)
    if (mv > 0.01) {
      headingX = mvx / mv
      headingZ = mvz / mv
    }
    const cap = pointAt(cS)
    rows.push({
      t,
      x: headX,
      y: 1.63 + 0.017 * Math.sin(t * 2 * Math.PI * 1.85) + (rnd() - 0.5) * 0.008,
      z: headZ,
      marker,
      flashing: '',
      cx: cap.x,
      cy: 0.9,
      cz: cap.z,
      seg: cap.seg,
      hx: headingX,
      hz: headingZ,
    })
  }
  const nextDt = () => 1 / 19 + (rnd() - 0.5) * 0.012

  // Loop parameter s runs Corner0 -> Corner3 -> Corner2 -> Corner1. The capsule
  // start (2.4384, 0) is START_OFFSET along the first edge; the walker starts at Corner0.
  let capS = START_OFFSET
  let headS = 0
  for (const step of plan) {
    if (step.kind === 'idle') {
      const end = t + step.dur
      while (t < end) {
        emit('', capS, headS, 0.15 * latNoise(t))
        t += nextDt()
      }
      continue
    }
    const lapStart = t
    lapStarts.push(lapStart)
    const lapCapStart = capS
    let speed = 1.55
    let nextChange = t + 3 + rnd() * 3
    let first = true
    let injectedGap = false
    for (;;) {
      if (t >= nextChange) {
        speed = 1.25 + rnd() * 0.65 // randomised capsule speed schedule (synthetic)
        nextChange = t + 3 + rnd() * 3
      }
      const done = capS - lapCapStart >= perimeter
      const cut = !step.complete && t - lapStart >= step.cutoff
      if (done || cut) {
        if (done) emit('Stop', capS, headS, 0.3 * latNoise(t))
        break
      }
      emit(first ? 'Start' : '', capS, headS, 0.32 * latNoise(t) + 0.12 * Math.sin(t * 1.3))
      first = false
      let dt = nextDt()
      if (lapStarts.length === 2 && !injectedGap && t - lapStart > 21) {
        dt = 0.66 // a dropped-frame gap, to exercise gap handling
        injectedGap = true
      }
      t += dt
      capS += speed * dt
      const lead = START_OFFSET + 0.45 * leadNoise(t)
      headS = Math.max(headS, capS - lead)
    }
    if (!step.complete) break
  }

  // Overlay-manager events, placed at the first sample at/after each time.
  const schedule: [number, number, string][] = [
    [0, 6, 'BSOD30SquareBinocularStart'],
    [0, 14, 'BSOD30SquareBinocularStop'],
    [0, 24, 'BSOD30SquareBinocularStart'], // stays ON across the lap boundary
    [1, 9, 'BSOD30SquareBinocularStop'],
    [1, 18, 'White70VerticalBinocularStart'], // second configuration in lap 2
    [1, 27, 'White70VerticalBinocularStop'],
    [2, 5, 'White80HorizontalMonocularStart'],
    [2, 11, 'OverlayFlickerDebug'], // deliberately undecodable
    [2, 17, 'White80HorizontalMonocularStop'],
  ]
  for (const [lap, offset, text] of schedule) {
    const at = lapStarts[lap]! + offset
    const r = rows.find((row) => row.t >= at && !row.marker)
    if (r) r.flashing = text
  }

  const f = (v: number, d = 4) => v.toFixed(d)
  const lines: string[] = [QUEST_HEADER + ',']
  const repeatAt = Math.floor(rows.length * 0.45)
  const blankAt = Math.floor(rows.length * 0.2)
  // A row with a missing Position.y cell, chosen to carry no marker or event so
  // the legacy parser and this one agree exactly on the demo.
  let droppedAt = Math.floor(rows.length * 0.3)
  while (rows[droppedAt]!.flashing || rows[droppedAt]!.marker) droppedAt++
  rows.forEach((r, i) => {
    if (i === repeatAt) lines.push(QUEST_HEADER) // spreadsheet-style repeated header
    if (i === blankAt) lines.push(',,,,,,,,,,,,')
    const dx = r.cx - r.x, dz = r.cz - r.z
    const distance = Math.hypot(dx, r.cy - r.y, dz)
    const horiz = Math.hypot(dx, dz)
    // CSV "Pitch" = horizontal angle to target, "Yaw" = vertical (see MIGRATION_NOTES).
    const relYaw = (Math.atan2(r.hx * dz - r.hz * dx, r.hx * dx + r.hz * dz) * 180) / Math.PI + (rnd() - 0.5) * 6
    const relPitch = (Math.atan2(r.cy - r.y, horiz) * 180) / Math.PI + (rnd() - 0.5) * 3
    const roll = (rnd() - 0.5) * 4
    const lateral = (() => {
      // distance to centreline segments, for the synthetic legacy collider field
      let best = Infinity
      for (let s = 0; s < 4; s++) {
        const a = loop[s]!, b = loop[s + 1]!
        const vx = b[0] - a[0], vz = b[1] - a[1]
        const u = Math.max(0, Math.min(1, ((r.x - a[0]) * vx + (r.z - a[1]) * vz) / (vx * vx + vz * vz)))
        best = Math.min(best, Math.hypot(r.x - a[0] - u * vx, r.z - a[1] - u * vz))
      }
      return best
    })()
    const legacy = i % 311 === 157 ? -1 : Math.hypot(lateral, r.y - 1.5)
    const y = i === droppedAt ? '' : f(r.y)
    lines.push(
      [clockText(t0Abs + r.t), f(distance, 3), String(r.seg), r.flashing, r.marker, f(r.x), y, f(r.z), f(relYaw, 2), f(relPitch, 2), f(roll, 2), f(legacy, 3)].join(',') + ',',
    )
  })

  // Synthetic "recorded" capsule companion at ~10 Hz with partial coverage.
  const tLines = ['Time,Target.x,Target.y,Target.z']
  const lastT = rows[rows.length - 1]!.t
  for (const r of rows) {
    if (r.t < 1.0 || r.t > lastT - 3.0) continue
    if (Math.round(r.t * 19) % 2) continue
    tLines.push([clockText(t0Abs + r.t), f(r.cx), f(r.cy), f(r.cz)].join(','))
  }

  return {
    questCsv: lines.join('\n') + '\n',
    targetCsv: tLines.join('\n') + '\n',
    corners,
    questFileName: 'demo_SYNTHETIC.csv',
    targetFileName: 'demo_SYNTHETIC_capsule.csv',
  }
}
