import { useMemo, useRef, type ReactNode } from 'react'
import { Tooltip } from 'radix-ui'
import { playback } from '../../playback/controller'
import { useLap, usePlayhead } from '../../state/lapContext'
import { fmtLapTime } from '../../lib/format'
import type { LapEventV1 } from '../../state/lapModelV1'
import type { Interval } from '../../data/overlays'

const ROW = 11
const GAP = 3

/**
 * Event-accurate lanes for a labchase_replay_v1 lap, aligned with the scrubber
 * thumb track (7px inset). Every edge is a recorded timestamp; booleans are
 * drawn as steps, never interpolated.
 */
export function LapTapeV1() {
  const { model } = useLap()
  const v = model.v1!
  const head = useRef<HTMLDivElement>(null)
  const d = model.duration || 1
  const pct = (t: number) => `${(Math.max(0, Math.min(d, t)) / d) * 100}%`
  const w = (a: number, b: number) => `max(1px, ${((Math.min(d, b) - Math.max(0, a)) / d) * 100}%)`
  usePlayhead(model, (t) => {
    if (head.current) head.current.style.left = pct(t)
  })

  const seek = (t: number) => {
    playback.pause()
    playback.seek(Math.max(0, Math.min(model.duration, t)))
  }
  const ov = v.overlay
  const lapEvents = v.events.filter((e) => e.e.type === 'LAP_STARTED' || e.e.type === 'LAP_ENDED')
  const showHide = v.events.filter((e) => e.e.type === 'OVERLAY_SHOW' || e.e.type === 'OVERLAY_HIDE' || e.e.type === 'FLASHING_STOPPED')
  const other = v.events.filter((e) => !['LAP_STARTED', 'LAP_ENDED', 'OVERLAY_SHOW', 'OVERLAY_HIDE', 'FLASHING_STOPPED', 'OVERLAY_VISIBILITY_TOGGLE'].includes(e.e.type))
  const label = (c: number) => (c >= 0 ? v.configs[c]!.label : 'configuration not recorded')

  const rows: { key: string; name: string; title: string; children: ReactNode }[] = [
    {
      key: 'lap',
      name: 'Lap',
      title: 'Capsule lap state: running (lap_running, sample resolution), returning to start, application paused, sample gaps, tracking loss. Ticks: LAP_STARTED / LAP_ENDED events.',
      children: (
        <>
          {v.runningIntervals.map(([a, b], i) => <Bar key={`r${i}`} a={a} b={b} pct={pct} w={w} className="bg-reference/45" title={`Capsule lap running ${fmtLapTime(a)}–${fmtLapTime(b)} (from lap_running samples)`} onClick={() => seek(a)} />)}
          {v.returningIntervals.map(([a, b], i) => <Bar key={`b${i}`} a={a} b={b} pct={pct} w={w} className="bg-target/40" title={`Capsule returning to start ${fmtLapTime(a)}–${fmtLapTime(b)}`} onClick={() => seek(a)} />)}
          {v.pausedIntervals.map(([a, b], i) => <Bar key={`p${i}`} a={a} b={b} pct={pct} w={w} className="hatch-uncertain" title={`Application paused ${fmtLapTime(a)}–${fmtLapTime(b)}`} onClick={() => seek(a)} />)}
          {model.gaps.map(([a, b], i) => <Bar key={`g${i}`} a={a} b={b} pct={pct} w={w} className="border-x border-ink-3 bg-stage" title={`No samples for ${(b - a).toFixed(3)} s: the pose is held, not interpolated`} onClick={() => seek(a)} />)}
          {v.trackingLoss.map(([a, b], i) => <Bar key={`t${i}`} a={a} b={b} pct={pct} w={w} className="bg-danger" title={`Headset not tracked ${fmtLapTime(a)}–${fmtLapTime(b)}`} onClick={() => seek(a)} />)}
          {v.trackMove && <Bar a={v.trackMove.t - v.t0} b={v.trackMove.t - v.t0} pct={pct} w={() => '2px'} className="bg-warn" title="The virtual track (Corner0) moved during this lap from here" onClick={() => seek(v.trackMove!.t - v.t0)} />}
          {lapEvents.map((e) => <Tick key={e.e.i} e={e} pct={pct} color={e.e.type === 'LAP_STARTED' ? 'bg-headset' : e.e.value === 'completed' ? 'bg-ink' : 'bg-danger'} shape="square" />)}
        </>
      ),
    },
    {
      key: 'en',
      name: 'Enabled',
      title: 'Overlay enabled by the overlay manager (OVERLAY_SHOW → OVERLAY_HIDE). Each block is one recorded configuration.',
      children: (
        <>
          {ov.unknownIntervals.map(([a, b], i) => <Bar key={`u${i}`} a={a} b={b} pct={pct} w={w} className="hatch-unknown" title="Overlay state not established yet" />)}
          {ov.configSegments.map((c, i) => (
            <Bar key={`c${i}`} a={c.a} b={c.b} pct={pct} w={w} className="bg-overlay/85 hover:bg-overlay overflow-hidden text-[9px] leading-[11px] text-black/80 px-1 whitespace-nowrap" title={`Overlay enabled ${fmtLapTime(c.a)}–${fmtLapTime(c.b)} · ${label(c.config)}`} onClick={() => seek(c.a)}>
              {(c.b - c.a) / d > 0.12 ? label(c.config) : null}
            </Bar>
          ))}
          {showHide.map((e) => <Tick key={e.e.i} e={e} pct={pct} color={e.e.type === 'OVERLAY_SHOW' ? 'bg-overlay' : 'bg-ink-2'} shape={e.e.type === 'OVERLAY_SHOW' ? 'square' : 'round'} />)}
        </>
      ),
    },
    {
      key: 'go',
      name: 'GameObj',
      title: 'Overlay GameObject active in the Unity hierarchy (OVERLAY_VISIBILITY_TOGGLE snapshots). Unity state changes, not measured photon onset.',
      children: <Pulses intervals={ov.activePulses} pct={pct} w={w} onSeek={seek} />,
    },
    {
      key: 'fl',
      name: 'Flashing',
      title: 'Flashing coroutine running (until FLASHING_STOPPED).',
      children: ov.flashingIntervals.map(([a, b], i) => <Bar key={i} a={a} b={b} pct={pct} w={w} className="border border-overlay bg-overlay/15" title={`Flashing ${fmtLapTime(a)}–${fmtLapTime(b)}`} onClick={() => seek(a)} />),
    },
    {
      key: 'ev',
      name: 'Events',
      title: 'Other recorded events: operator commands, capsule visibility, diagnostics, session start/end, pause/resume.',
      children: other.map((e) => <Tick key={e.e.i} e={e} pct={pct} color={e.e.type === 'PHOTON_COMMAND' ? 'bg-accent' : e.e.type.startsWith('APPLICATION') ? 'bg-danger' : 'bg-ink-3'} shape="diamond" />),
    },
  ]
  const height = rows.length * (ROW + GAP)

  return (
    <div className="relative mx-[7px] mb-1" style={{ height }} aria-label="Recorded lap state and overlay events">
      {rows.map((r, k) => (
        <div key={r.key} className="absolute inset-x-0" style={{ top: k * (ROW + GAP), height: ROW }}>
          <span className="absolute -left-[38px] top-0 w-[36px] text-[9.5px] leading-[11px] text-ink-3" title={r.title}>
            {r.name}
          </span>
          <div className="absolute inset-0 rounded-[2px] bg-surface-2 ring-1 ring-line-soft" />
          {r.children}
        </div>
      ))}
      <div ref={head} className="pointer-events-none absolute -top-[2px] w-px -translate-x-1/2 bg-ink" style={{ height: height + 2 }} />
    </div>
  )
}

function Bar({ a, b, pct, w, className, title, onClick, children }: { a: number; b: number; pct: (t: number) => string; w: (a: number, b: number) => string; className: string; title: string; onClick?: () => void; children?: ReactNode }) {
  return (
    <button type="button" tabIndex={-1} className={`absolute inset-y-0 rounded-[1px] ${className}`} style={{ left: pct(a), width: w(a, b) }} title={title} aria-label={title} onClick={onClick}>
      {children}
    </button>
  )
}

/** GameObject-active pulses; thousands are possible, so they are one SVG path. */
function Pulses({ intervals, pct, w, onSeek }: { intervals: Interval[]; pct: (t: number) => string; w: (a: number, b: number) => string; onSeek: (t: number) => void }) {
  const { model } = useLap()
  const d = model.duration || 1
  const path = useMemo(() => intervals.map(([a, b]) => `M${(a / d) * 1000},0H${Math.max((a / d) * 1000 + 0.6, (b / d) * 1000)}V1H${(a / d) * 1000}Z`).join(''), [intervals, d])
  if (!intervals.length) return null
  if (intervals.length <= 60) {
    return intervals.map(([a, b], i) => <Bar key={i} a={a} b={b} pct={pct} w={w} className="bg-overlay" title={`GameObject active ${fmtLapTime(a)}–${fmtLapTime(b)} (${((b - a) * 1000).toFixed(0)} ms)`} onClick={() => onSeek(a)} />)
  }
  return (
    <svg className="absolute inset-0 h-full w-full" viewBox="0 0 1000 1" preserveAspectRatio="none" aria-label={`${intervals.length} GameObject-active pulses`}>
      <path d={path} fill="var(--overlay)" />
    </svg>
  )
}

function Tick({ e, pct, color, shape }: { e: LapEventV1; pct: (t: number) => string; color: string; shape: 'square' | 'round' | 'diamond' }) {
  const verb = e.e.type.replaceAll('_', ' ').toLowerCase()
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          className="group absolute -top-[2px] flex h-[15px] w-[10px] -translate-x-1/2 flex-col items-center"
          style={{ left: pct(e.lapT) }}
          onClick={() => {
            playback.pause()
            playback.seek(e.lapT)
          }}
          aria-label={`${e.e.type} at ${e.lapT.toFixed(3)} s${e.e.value ? `: ${e.e.value}` : ''}. Jump there.`}
        >
          <span className={`block h-[7px] w-[7px] ${shape === 'round' ? 'rounded-full' : shape === 'diamond' ? 'rotate-45' : ''} ${color} ring-2 ring-surface transition-transform group-hover:scale-125`} />
          <span className={`block h-[8px] w-px ${color}`} />
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="tip max-w-[320px]" sideOffset={4}>
          <div className="font-medium">{e.e.type}</div>
          {e.e.value && <div className="font-mono text-[11px]">{e.e.value}</div>}
          {e.e.details && <div className="break-words text-ink-2">{e.e.details}</div>}
          <div className="text-ink-3">
            Lap {fmtLapTime(e.lapT)} · elapsed_s {e.e.t.toFixed(3)} · frame {Number.isFinite(e.e.unityFrame) ? e.e.unityFrame : '—'} · line {e.e.line}
          </div>
          {e.e.type === 'PHOTON_COMMAND' && <div className="text-warn">Command received; settings may be pending, not yet applied.</div>}
          <span className="sr-only">{verb}</span>
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}
