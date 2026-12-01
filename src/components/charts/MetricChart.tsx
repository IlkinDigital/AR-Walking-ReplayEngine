import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { scaleLinear } from '@visx/scale'
import { AxisBottom, AxisLeft } from '@visx/axis'
import { ChevronDown } from 'lucide-react'
import { hover, playback } from '../../playback/controller'
import { cursorAt, decimateIndices, lerpAt } from '../../playback/sampling'
import { useLap, usePlayhead } from '../../state/lapContext'
import type { LapModel } from '../../state/lapModel'
import { LANE_LABELS, LANES_BY_FORMAT, useStudio, type LaneKey } from '../../state/store'
import type { TrackSource } from '../../data/types'
import { stepAt } from '../../data/v1/overlay'
import { fmtLapTime, fmtNum } from '../../lib/format'

type Provenance = 'recorded' | 'computed'

interface Series {
  name: string
  values: ArrayLike<number>
  color: string
  dashed?: boolean
  /** Break the line where consecutive values jump by more than half of this (angle wrap). */
  wrap?: number
}
interface Lane {
  key: LaneKey
  title: string
  detail: string
  unit: string
  provenance: Provenance
  series: Series[]
  available: boolean
  unavailableReason?: string
  custom?: boolean
  /** Overrides the provenance caption in the lane title. */
  note?: string
  zeroLine?: boolean
  /** 'overlay' lanes draw recorded boolean steps instead of series. */
  kind?: 'series' | 'overlay'
  /** Fixed y domain (e.g. angles). */
  domain?: [number, number]
}

const ML = 54
const MR = 14
const LANE_H = 62
const LANE_GAP = 8
const AXIS_H = 22

function buildLanes(m: LapModel, signed: boolean, trackSource: TrackSource | null, centerlineSigned = false): Lane[] {
  if (m.v1) return buildLanesV1(m, centerlineSigned)
  return [
    {
      key: 'deviation',
      title: signed ? 'Signed horizontal deviation' : 'Horizontal deviation from reference',
      detail: signed ? 'XZ distance from the RAW headset position to the nearest track segment; + outside the rectangle, − inside' : 'XZ distance from the RAW headset position to the nearest track segment',
      unit: 'm',
      provenance: 'computed',
      available: m.reference !== null,
      unavailableReason: 'No reference track.',
      custom: trackSource === 'custom',
      zeroLine: signed,
      series: [
        ...(m.reference ? [{ name: 'Raw', values: signed ? m.reference.signed : m.reference.dist, color: 'var(--deviation)' }] : []),
        // Diagnostic only: plotted dashed and named so it cannot be read as the measurement.
        ...(m.alignedReference ? [{ name: 'Aligned (diagnostic)', values: signed ? m.alignedReference.signed : m.alignedReference.dist, color: 'var(--illustrative)', dashed: true }] : []),
      ],
    },
    {
      key: 'speed',
      title: 'Headset speed',
      detail: 'Horizontal (X/Z) speed of the headset, from a local linear fit of recorded position over ±0.25 s. Not computed across sample gaps.',
      unit: 'm/s',
      provenance: 'computed',
      note: 'derived from recorded positions · horizontal · ±0.25 s fit',
      available: m.n >= 4,
      unavailableReason: 'Too few samples in this lap.',
      series: [{ name: 'Speed', values: m.kinematics.speed, color: 'var(--headset)' }],
    },
    {
      key: 'accel',
      title: 'Acceleration along the path',
      detail: 'Rate of change of horizontal speed (+ speeding up, − slowing down), fitted over ±0.35 s. Not computed across sample gaps.',
      unit: 'm/s²',
      provenance: 'computed',
      note: 'derived from speed · + speeding up · ±0.35 s fit',
      available: m.n >= 4,
      unavailableReason: 'Too few samples in this lap.',
      zeroLine: true,
      series: [{ name: 'Acceleration', values: m.kinematics.accel, color: 'var(--reference)' }],
    },
    {
      key: 'distance',
      title: 'Distance to capsule',
      detail: 'Logged 3D headset–capsule distance. It cannot locate the capsule.',
      unit: 'm',
      provenance: 'recorded',
      available: m.distance !== null,
      unavailableReason: 'No Distance column in this file.',
      series: m.distance ? [{ name: 'Distance', values: m.distance, color: 'var(--target)' }] : [],
    },
    {
      key: 'legacy',
      title: 'Legacy Deviation field',
      detail: 'Logged 3D distance to the centreline collider. Not lateral path error.',
      unit: 'm',
      provenance: 'recorded',
      available: m.legacyDeviation !== null,
      unavailableReason: 'No Deviation column in this file.',
      series: m.legacyDeviation ? [{ name: 'Deviation (legacy)', values: m.legacyDeviation, color: 'var(--text-2)' }] : [],
    },
    {
      key: 'height',
      title: 'Head height',
      detail: 'Recorded Position.y of the headset camera',
      unit: 'm',
      provenance: 'recorded',
      available: true,
      series: [{ name: 'Position.y', values: m.y, color: 'var(--headset)' }],
    },
    {
      key: 'angles',
      title: 'CSV angle columns, as labelled',
      detail: '“Pitch” is likely target-relative yaw and “Yaw” target-relative pitch. Not head orientation.',
      unit: '°',
      provenance: 'recorded',
      available: Boolean(m.pitch || m.yaw || m.roll),
      unavailableReason: 'No Pitch/Yaw/Roll columns in this file.',
      series: [
        m.pitch && { name: 'Pitch', values: m.pitch, color: 'var(--text)' },
        m.yaw && { name: 'Yaw', values: m.yaw, color: 'var(--text-3)', dashed: true },
        m.roll && { name: 'Roll', values: m.roll, color: 'var(--reference)' },
      ].filter(Boolean) as Series[],
    },
  ]
}

function buildLanesV1(m: LapModel, _signed: boolean): Lane[] {
  const v = m.v1!
  const routeNote = m.track ? (m.track.source === 'recorded' ? (m.track.borrowedFromLap != null ? `against lap ${m.track.borrowedFromLap} corners (borrowed)` : 'against this lap\'s recorded corners') : 'against the NOMINAL layout (not recorded)') : ''
  return [
    {
      key: 'overlayState',
      title: 'Overlay state',
      detail: 'Recorded step functions: enabled (OVERLAY_SHOW/HIDE), GameObject active (visibility toggles), flashing coroutine. Unity state changes, not photon onset.',
      unit: '',
      provenance: 'recorded',
      note: v.overlay.source === 'events' ? 'recorded events · Unity GameObject state, not photon onset' : v.overlay.source === 'samples' ? 'from sample snapshots only (no events.csv) · sample resolution' : 'not recorded',
      available: v.overlay.source !== 'none',
      unavailableReason: 'No overlay state in this recording.',
      kind: 'overlay',
      series: [],
    },
    {
      key: 'speed',
      title: 'Headset speed',
      detail: 'Horizontal (X/Z) speed of the headset from a local fit of recorded positions over ±0.25 s. Not computed across gaps or untracked samples.',
      unit: 'm/s',
      provenance: 'computed',
      note: 'derived from recorded head positions · horizontal',
      available: m.n >= 4,
      unavailableReason: 'Too few samples in this lap.',
      series: [{ name: 'Headset', values: m.kinematics.speed, color: 'var(--headset)' }],
    },
    {
      key: 'capsuleSpeed',
      title: 'Capsule speed',
      detail: 'capsule_measured_speed_mps (from consecutive recorded positions) and capsule_commanded_speed_mps (selected nominal speed, dashed).',
      unit: 'm/s',
      provenance: 'recorded',
      note: 'recorded · measured / commanded (dashed)',
      available: v.session.samples.present.has('capsule_measured_speed_mps') || v.session.samples.present.has('capsule_commanded_speed_mps'),
      unavailableReason: 'No capsule speed columns in samples.csv.',
      series: [
        { name: 'Measured', values: v.capsuleSpeed, color: 'var(--target)' },
        { name: 'Commanded', values: v.capsuleCommanded, color: 'var(--text-2)', dashed: true },
      ],
    },
    {
      key: 'distance',
      title: 'Head–capsule distance',
      detail: 'head_capsule_distance_m as recorded by Unity (3D).',
      unit: 'm',
      provenance: 'recorded',
      available: v.session.samples.present.has('head_capsule_distance_m'),
      unavailableReason: 'No head_capsule_distance_m column.',
      series: [{ name: 'Distance', values: m.distance!, color: 'var(--target)' }],
    },
    {
      key: 'targetYaw',
      title: 'Target-relative horizontal angle',
      detail: 'target_relative_yaw_deg: horizontal angle to the target face relative to headset-forward. Not absolute head orientation.',
      unit: '°',
      provenance: 'recorded',
      note: 'recorded · relative to headset-forward, not head yaw',
      zeroLine: true,
      available: v.session.samples.present.has('target_relative_yaw_deg'),
      unavailableReason: 'No target_relative_yaw_deg column.',
      series: [{ name: 'Yaw to target', values: v.targetYaw, color: 'var(--text)' }],
    },
    {
      key: 'targetPitch',
      title: 'Target-relative vertical angle',
      detail: 'target_relative_pitch_deg, Unity sign convention: positive = target BELOW headset-forward.',
      unit: '°',
      provenance: 'recorded',
      note: 'recorded · + = target below headset-forward',
      zeroLine: true,
      available: v.session.samples.present.has('target_relative_pitch_deg'),
      unavailableReason: 'No target_relative_pitch_deg column.',
      series: [{ name: 'Pitch to target', values: v.targetPitch, color: 'var(--text-2)' }],
    },
    {
      key: 'routeDev',
      title: 'Distance to capsule waypoint route',
      detail: 'Horizontal distance from the head to the nearest edge of the corner rectangle the capsule follows. This is NOT necessarily the participant\'s lane deviation.',
      unit: 'm',
      provenance: 'computed',
      note: `computed ${routeNote} · not lane deviation`,
      available: m.reference !== null,
      unavailableReason: 'No recorded track corners for this lap.',
      series: m.reference ? [{ name: 'Route distance', values: m.reference.dist, color: 'var(--reference)' }] : [],
    },
    {
      key: 'centerlineDev',
      title: 'Horizontal deviation from walking centerline',
      detail: 'Horizontal distance from the head to the long axis of the recorded centerline BoxColliders (reconstructed from centerline_colliders.csv).',
      unit: 'm',
      provenance: 'computed',
      note: v.colliders && !v.colliders.reconstructable ? 'computed · centerline PARTIAL (some colliders not reconstructable)' : 'computed from recorded collider geometry',
      available: v.centerlineDev !== null,
      unavailableReason: v.colliders ? 'No enabled BoxCollider could be reconstructed.' : 'No centerline_colliders.csv for this lap.',
      series: v.centerlineDev ? [{ name: 'Centerline deviation', values: v.centerlineDev, color: 'var(--centerline)' }] : [],
    },
    {
      key: 'headOrientation',
      title: 'Head orientation',
      detail: 'Euler angles derived from the recorded head quaternion (Unity convention): yaw about +Y (0 = +Z), pitch + = looking down, roll.',
      unit: '°',
      provenance: 'computed',
      note: 'derived from recorded quaternion · Corner0 frame · pitch + down',
      available: m.quaternion !== null,
      unavailableReason: 'No head quaternion.',
      domain: [-180, 180],
      series: [
        { name: 'Yaw', values: v.headEuler.yaw, color: 'var(--headset)', wrap: 360 },
        { name: 'Pitch', values: v.headEuler.pitch, color: 'var(--text)' },
        { name: 'Roll', values: v.headEuler.roll, color: 'var(--text-3)', dashed: true },
      ],
    },
    {
      key: 'angularSpeed',
      title: 'Head angular speed',
      detail: 'Rotation rate between neighbouring recorded quaternions. Not computed across gaps or untracked samples.',
      unit: '°/s',
      provenance: 'computed',
      note: 'derived from recorded quaternion',
      available: m.quaternion !== null,
      unavailableReason: 'No head quaternion.',
      series: [{ name: 'Turn rate', values: v.angularSpeed, color: 'var(--headset)' }],
    },
    {
      key: 'accel',
      title: 'Headset acceleration along the path',
      detail: 'Rate of change of horizontal headset speed (+ speeding up).',
      unit: 'm/s²',
      provenance: 'computed',
      note: 'derived from speed',
      zeroLine: true,
      available: m.n >= 4,
      unavailableReason: 'Too few samples in this lap.',
      series: [{ name: 'Acceleration', values: m.kinematics.accel, color: 'var(--reference)' }],
    },
    {
      key: 'height',
      title: 'Head height',
      detail: 'head_corner0_y as recorded (Corner0-relative).',
      unit: 'm',
      provenance: 'recorded',
      available: true,
      series: [{ name: 'head_corner0_y', values: m.y, color: 'var(--headset)' }],
    },
  ]
}

function domainOf(lane: Lane): [number, number] {
  if (lane.domain) return lane.domain
  let lo = Infinity, hi = -Infinity
  for (const s of lane.series) {
    for (let i = 0; i < s.values.length; i++) {
      const v = s.values[i]!
      if (Number.isFinite(v)) {
        if (v < lo) lo = v
        if (v > hi) hi = v
      }
    }
  }
  if (!Number.isFinite(lo)) return [0, 1]
  const fromZero = ['deviation', 'speed', 'capsuleSpeed', 'distance', 'routeDev', 'centerlineDev', 'angularSpeed'].includes(lane.key)
  if (fromZero && !lane.zeroLine) lo = 0
  if (lane.zeroLine) {
    const m = Math.max(Math.abs(lo), Math.abs(hi), 0.05)
    return [-m, m]
  }
  const pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.05 || 0.1
  return [fromZero ? 0 : lo - pad, hi + pad]
}

/**
 * SVG path of a series. The pen lifts at missing values, where `joinOk`
 * forbids joining two samples (v1: gaps, untracked samples), and at angle
 * wraps, so a line never implies data that was not recorded.
 */
function pathFor(t: Float64Array, v: ArrayLike<number>, x: (t: number) => number, y: (v: number) => number, buckets: number, joinOk?: Uint8Array, wrap?: number): string {
  const idx = decimateIndices(t, v, 0, t[t.length - 1] ?? 1, buckets)
  let d = ''
  let pen = false
  let prevI = -1
  for (const i of idx) {
    const val = v[i]!
    if (!Number.isFinite(val)) {
      pen = false
      continue
    }
    if (pen && joinOk) {
      for (let k = prevI; k < i; k++) if (!joinOk[k]) { pen = false; break }
    }
    if (pen && wrap && Math.abs(val - v[prevI]!) > wrap / 2) pen = false
    d += `${pen ? 'L' : 'M'}${x(t[i]!).toFixed(1)},${y(val).toFixed(1)}`
    pen = true
    prevI = i
  }
  return d
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [w, setW] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e!.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, w] as const
}

export function ChartPanel() {
  const open = useStudio((s) => s.chartsOpen)
  const setOpen = useStudio((s) => s.setChartsOpen)
  const lanes = useStudio((s) => s.lanes)
  const toggle = useStudio((s) => s.toggleLane)
  const signed = useStudio((s) => s.signedDeviation)
  const setSigned = useStudio((s) => s.setSignedDeviation)
  const { model } = useLap()
  const trackSource = model.track?.source ?? null
  const all = useMemo(() => {
    const lanesForModel = buildLanes(model, signed, trackSource)
    const order = LANES_BY_FORMAT[model.format]
    return order.map((k) => lanesForModel.find((l) => l.key === k)).filter((l): l is Lane => Boolean(l))
  }, [model, signed, trackSource])

  return (
    <section className="panel" aria-label="Synchronised metrics">
      <div className="panel-tab">
        <button type="button" className="panel-tab__title cursor-pointer border-0 font-[inherit] text-[11.5px]" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChevronDown size={13} className={`transition-transform ${open ? '' : '-rotate-90'}`} />
          Metrics
        </button>
        <span className="text-ink-3">Synced to the playhead · hover to preview, click to seek</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 px-4 py-1.5">
        {open && (
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Chart lanes">
            {all.map((l) => (
              <button
                key={l.key}
                type="button"
                aria-pressed={lanes[l.key] && l.available}
                disabled={!l.available && l.key !== 'deviation'}
                onClick={() => toggle(l.key)}
                title={l.available ? l.detail : l.unavailableReason}
                className={`tag cursor-pointer ${!l.available ? 'tag--na' : lanes[l.key] ? (l.provenance === 'computed' ? 'tag--computed' : 'tag--recorded') : ''} ${lanes[l.key] && l.available ? 'bg-surface-2' : 'opacity-70 hover:opacity-100'}`}
              >
                {LANE_LABELS[l.key]}
              </button>
            ))}
            {!model.v1 && model.reference && lanes.deviation && (
              <label className="ml-1 inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] text-ink-2">
                <input type="checkbox" checked={signed} onChange={(e) => setSigned(e.target.checked)} className="accent-[var(--deviation)]" />
                Signed (+ outside)
              </label>
            )}
          </div>
        )}
        <span className="ml-auto hidden items-center gap-3 text-[11px] text-ink-3 lg:flex">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-4 rounded-[2px] bg-overlay/60" /> {model.v1 ? 'Overlay enabled (recorded events)' : 'Overlay active (manager state)'}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="hatch-unknown inline-block h-2.5 w-4 rounded-[2px]" /> State unknown
          </span>
        </span>
      </div>
      {open && <Chart lanes={all.filter((l) => lanes[l.key] && (l.available || l.key === 'deviation'))} model={model} />}
    </section>
  )
}

function Chart({ lanes, model }: { lanes: Lane[]; model: LapModel }) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const innerW = Math.max(10, width - ML - MR)
  const height = lanes.length * (LANE_H + LANE_GAP) + AXIS_H
  const x = useMemo(() => scaleLinear<number>({ domain: [0, model.duration || 1], range: [0, innerW] }), [model.duration, innerW])

  if (!lanes.length) {
    return <p className="px-4 pb-3 text-[12px] text-ink-3">Select a lane above to plot it against lap time.</p>
  }
  return (
    <div ref={ref} className="relative select-none px-0 pb-2">
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={`Lap metrics: ${lanes.map((l) => l.title).join(', ')}, against lap time, with overlay-active intervals shaded.`}>
          <defs>
            <pattern id="hatch-unknown" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="2" height="6" fill="var(--unknown)" opacity="0.35" />
            </pattern>
            <pattern id="hatch-uncertain" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
              <rect width="2" height="6" fill="var(--danger)" opacity="0.35" />
            </pattern>
          </defs>
          <g transform={`translate(${ML},0)`}>
            <Lanes lanes={lanes} model={model} x={x} innerW={innerW} />
            <AxisBottom
              top={height - AXIS_H}
              scale={x}
              numTicks={Math.max(3, Math.floor(innerW / 90))}
              tickFormat={(v) => fmtLapTime(Number(v)).replace(/\.00$/, '')}
              stroke="var(--line)"
              tickStroke="var(--line)"
              tickLength={4}
              tickLabelProps={() => ({ fill: 'var(--text-3)', fontSize: 10.5, textAnchor: 'middle', fontFamily: 'inherit', dy: 2 })}
            />
            <Interaction model={model} x={x} innerW={innerW} height={height - AXIS_H} lanes={lanes} />
          </g>
        </svg>
      )}
    </div>
  )
}

const Lanes = memo(function Lanes({ lanes, model, x, innerW }: { lanes: Lane[]; model: LapModel; x: (t: number) => number; innerW: number }) {
  const total = lanes.length * (LANE_H + LANE_GAP) - LANE_GAP
  return (
    <g>
      {/* Overlay-manager intervals span every lane. */}
      {model.overlay.unknownIntervals.map(([a, b], i) => (
        <rect key={`u${i}`} x={x(a)} width={Math.max(1, x(b) - x(a))} y={0} height={total} fill="url(#hatch-unknown)" />
      ))}
      {model.overlay.intervals.map(([a, b], i) => (
        <rect key={`a${i}`} x={x(a)} width={Math.max(1, x(b) - x(a))} y={0} height={total} fill="var(--overlay-soft)" />
      ))}
      {model.overlay.uncertainIntervals.map(([a, b], i) => (
        <rect key={`x${i}`} x={x(a)} width={Math.max(1, x(b) - x(a))} y={0} height={total} fill="url(#hatch-uncertain)" />
      ))}
      {lanes.map((lane, k) => {
        const top = k * (LANE_H + LANE_GAP)
        if (!lane.available) {
          return (
            <g key={lane.key} transform={`translate(0,${top})`}>
              <rect width={innerW} height={LANE_H} fill="var(--surface-2)" opacity={0.5} rx={4} />
              <text x={innerW / 2} y={LANE_H / 2} textAnchor="middle" fontSize={12} fill="var(--text-3)">
                {lane.title}: unavailable. {lane.unavailableReason}
              </text>
            </g>
          )
        }
        if (lane.kind === 'overlay') {
          return (
            <g key={lane.key} transform={`translate(0,${top})`}>
              <OverlayLane model={model} x={x} innerW={innerW} />
              <text x={8} y={12} fontSize={11} fontWeight={600} fill="var(--text)">
                {lane.title}
                <tspan fill="var(--text-3)" fontWeight={400}>
                  {'  '}
                  {lane.note}
                </tspan>
              </text>
            </g>
          )
        }
        const [d0, d1] = domainOf(lane)
        const y = scaleLinear<number>({ domain: [d0, d1], range: [LANE_H - 2, 8], nice: !lane.domain })
        return (
          <g key={lane.key} transform={`translate(0,${top})`}>
            <line x1={0} x2={innerW} y1={LANE_H} y2={LANE_H} stroke="var(--line-soft)" />
            {lane.zeroLine && <line x1={0} x2={innerW} y1={y(0)} y2={y(0)} stroke="var(--line)" strokeDasharray="3 3" />}
            <AxisLeft
              scale={y}
              numTicks={3}
              stroke="transparent"
              tickStroke="var(--line)"
              tickLength={3}
              tickFormat={(v) => fmtNum(Number(v), Math.abs(d1 - d0) < 2 ? 2 : Math.abs(d1 - d0) < 20 ? 1 : 0)}
              tickLabelProps={() => ({ fill: 'var(--text-3)', fontSize: 10, textAnchor: 'end', fontFamily: 'inherit', dx: -3, dy: 3 })}
            />
            {lane.series.map((s) => (
              <path key={s.name} d={pathFor(model.t, s.values, x, y, Math.round(innerW), model.v1?.interpOk, s.wrap)} fill="none" stroke={s.color} strokeWidth={1.5} strokeDasharray={s.dashed ? '4 3' : undefined} strokeLinejoin="round" />
            ))}
            <text x={8} y={12} fontSize={11} fontWeight={600} fill="var(--text)">
              {lane.title}
              <tspan fill="var(--text-3)" fontWeight={400}>
                {'  '}
                {lane.unit} · {lane.note ?? (lane.provenance === 'computed' ? (lane.custom ? 'computed against custom track' : 'computed against LabChase track') : 'recorded')}
                {lane.series.length > 1 ? ` · ${lane.series.map((s) => s.name).join(' / ')}` : ''}
              </tspan>
            </text>
          </g>
        )
      })}
    </g>
  )
})

/** Three recorded boolean rows: enabled, GameObject active, flashing. Steps only. */
function OverlayLane({ model, x, innerW }: { model: LapModel; x: (t: number) => number; innerW: number }) {
  const v = model.v1!
  const rows: [string, [number, number][], string, string][] = [
    ['enabled', v.overlay.enabledIntervals, 'var(--overlay)', '0.85'],
    ['GameObject active', v.overlay.activePulses, 'var(--overlay)', '1'],
    ['flashing', v.overlay.flashingIntervals, 'var(--overlay)', '0.35'],
  ]
  const rowH = 11
  return (
    <g>
      <line x1={0} x2={innerW} y1={LANE_H} y2={LANE_H} stroke="var(--line-soft)" />
      {rows.map(([name, iv, color, op], k) => {
        const y0 = 18 + k * (rowH + 3)
        return (
          <g key={name}>
            <rect x={0} y={y0} width={innerW} height={rowH} fill="var(--surface-2)" opacity={0.6} />
            {iv.map(([a, b], i) => (
              <rect key={i} x={x(a)} y={y0} width={Math.max(0.75, x(b) - x(a))} height={rowH} fill={color} opacity={Number(op)} />
            ))}
            <text x={-4} y={y0 + rowH - 2} textAnchor="end" fontSize={9.5} fill="var(--text-3)">
              {name === 'GameObject active' ? 'GO' : name === 'enabled' ? 'on' : 'flash'}
            </text>
          </g>
        )
      })}
    </g>
  )
}

/** Playhead (imperative), hover preview, click/drag to seek. */
function Interaction({ model, x, innerW, height, lanes }: { model: LapModel; x: ReturnType<typeof scaleLinear<number>>; innerW: number; height: number; lanes: Lane[] }) {
  const head = useRef<SVGLineElement>(null)
  const [hoverT, setHoverT] = useState<number | null>(null)
  const dragging = useRef(false)

  usePlayhead(model, (t) => {
    head.current?.setAttribute('transform', `translate(${x(t)},0)`)
  })
  useEffect(() => () => hover.set(null), [])

  const tAt = (e: React.PointerEvent<SVGRectElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    return Math.max(0, Math.min(model.duration, x.invert(e.clientX - r.left)))
  }
  const c = hoverT !== null ? cursorAt(model.t, hoverT) : null
  const hx = hoverT !== null ? x(hoverT) : 0
  const flip = hx > innerW - 220

  return (
    <g>
      <line ref={head} x1={0} x2={0} y1={0} y2={height} stroke="var(--text)" strokeWidth={1.25} pointerEvents="none" />
      {hoverT !== null && c && (
        <g pointerEvents="none">
          <line x1={hx} x2={hx} y1={0} y2={height} stroke="var(--text-3)" strokeDasharray="2 3" />
          <foreignObject x={flip ? hx - 214 : hx + 10} y={4} width={204} height={Math.min(height - 8, 40 + lanes.length * 34)}>
            <div className="rounded-[2px] border border-edge bg-hud px-2.5 py-1.5 text-[11.5px]">
              <div className="flex justify-between font-semibold num">
                <span>{fmtLapTime(hoverT)}</span>
                <HoverOverlayState model={model} t={hoverT} i={c.i} />
              </div>
              {lanes
                .filter((l) => l.available && l.kind !== 'overlay')
                .flatMap((l) =>
                  l.series.map((s) => (
                    <div key={l.key + s.name} className="flex justify-between gap-2 num">
                      <span className="truncate text-ink-3">{l.series.length > 1 ? s.name : LANE_LABELS[l.key]}</span>
                      <span style={{ color: s.color }}>
                        {fmtNum(lerpAt(s.values, c), l.unit === '°' ? 1 : l.unit === 'm' ? 3 : 2)} {l.unit}
                      </span>
                    </div>
                  )),
                )}
            </div>
          </foreignObject>
        </g>
      )}
      <rect
        width={innerW}
        height={height}
        fill="transparent"
        style={{ cursor: 'crosshair', touchAction: 'none' }}
        onPointerMove={(e) => {
          const t = tAt(e)
          setHoverT(t)
          hover.set(t)
          if (dragging.current) playback.seek(t)
        }}
        onPointerLeave={() => {
          setHoverT(null)
          hover.set(null)
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          dragging.current = true
          playback.pause()
          playback.seek(tAt(e))
        }}
        onPointerUp={() => {
          dragging.current = false
        }}
      />
    </g>
  )
}

function HoverOverlayState({ model, t, i }: { model: LapModel; t: number; i: number }) {
  if (model.v1) {
    const st = model.v1.t0 + t
    const en = stepAt(model.v1.overlay.enabled, st)
    const go = stepAt(model.v1.overlay.active, st)
    return <span className={en === 1 ? 'text-overlay' : 'text-ink-3'}>{en === 1 ? `Enabled · GO ${go === 1 ? 'on' : 'off'}` : en === 0 ? 'Overlay off' : 'State unknown'}</span>
  }
  return <span className={model.state[i] === 1 ? 'text-overlay' : 'text-ink-3'}>{model.state[i] === 1 ? 'Overlay active' : model.state[i] === 0 ? 'Overlay off' : 'State unknown'}</span>
}
