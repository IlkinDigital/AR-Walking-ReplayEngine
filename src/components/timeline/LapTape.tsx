import { useRef } from 'react'
import { Tooltip } from 'radix-ui'
import { playback } from '../../playback/controller'
import { useLap, usePlayhead } from '../../state/lapContext'
import { formatClock } from '../../data/clock'
import { fmtLapTime } from '../../lib/format'
import type { LapEvent } from '../../state/lapModel'

/**
 * The overlay-manager lane for the current lap: verified active intervals
 * (amber), no decodable state yet (grey hatch), state after an undecodable
 * marker (red hatch), recorded ON/OFF transitions (ticks), sample gaps.
 * Aligned to the scrubber thumb track below it (7px inset each side).
 */
export function LapTape() {
  const { model } = useLap()
  const head = useRef<HTMLDivElement>(null)
  const d = model.duration || 1
  const pct = (t: number) => `${(t / d) * 100}%`
  const w = (a: number, b: number) => `${((b - a) / d) * 100}%`
  const ov = model.overlay

  usePlayhead(model, (t) => {
    if (head.current) head.current.style.left = pct(t)
  })

  return (
    <div className="relative mx-[7px] mb-0.5 h-[30px]" aria-label="Overlay-manager state for this lap">
      {/* lane background */}
      <div className="absolute inset-x-0 top-[13px] h-[12px] rounded-[3px] bg-surface-2 ring-1 ring-line-soft" />
      {ov.unknownIntervals.map(([a, b], i) => (
        <div key={`u${i}`} className="hatch-unknown absolute top-[13px] h-[12px] rounded-[2px]" style={{ left: pct(a), width: w(a, b) }} title="No decodable overlay state yet" />
      ))}
      {ov.intervals.map(([a, b], i) => (
        <button
          key={`a${i}`}
          type="button"
          className="absolute top-[13px] h-[12px] rounded-[2px] bg-overlay/85 hover:bg-overlay"
          style={{ left: pct(a), width: w(a, b) }}
          onClick={() => playback.seek(a)}
          aria-label={`Overlay active ${a.toFixed(2)} to ${b.toFixed(2)} seconds. Jump to start.`}
          title={`Overlay active ${fmtLapTime(a)} – ${fmtLapTime(b)}`}
        />
      ))}
      {ov.uncertainIntervals.map(([a, b], i) => (
        <div key={`x${i}`} className="hatch-uncertain absolute top-[13px] h-[12px] rounded-[2px]" style={{ left: pct(a), width: w(a, b) }} title="State uncertain after an undecodable marker" />
      ))}
      {model.gaps.map(([a, b], i) => (
        <div key={`g${i}`} className="absolute top-[11px] h-[16px] border-x border-ink-3/70 bg-stage/60" style={{ left: pct(a), width: `max(2px, ${w(a, b)})` }} title={`No samples for ${(b - a).toFixed(2)} s`} />
      ))}
      {model.events.map((e, i) => (
        <EventTick key={i} e={e} left={pct(e.lapT)} />
      ))}
      {ov.carriedIn && (
        <span className={`absolute left-0 top-0 -translate-x-[7px] text-[10px] leading-none ${ov.carriedIn.state ? 'text-overlay' : 'text-ink-3'}`}>
          ◂ {ov.carriedIn.state ? 'on' : 'off'} carried in
        </span>
      )}
      <div ref={head} className="pointer-events-none absolute top-[8px] h-[22px] w-px -translate-x-1/2 bg-ink" />
    </div>
  )
}

function EventTick({ e, left }: { e: LapEvent; left: string }) {
  const color = e.kind === 'on' ? 'bg-overlay' : e.kind === 'off' ? 'bg-ink-2' : 'bg-danger'
  const verb = e.kind === 'on' ? 'Overlay ON recorded' : e.kind === 'off' ? 'Overlay OFF recorded' : 'Undecodable marker'
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          className="group absolute top-0 flex h-[28px] w-[14px] -translate-x-1/2 flex-col items-center"
          style={{ left }}
          onClick={() => {
            playback.pause()
            playback.seek(e.lapT)
          }}
          aria-label={`${verb} at ${e.lapT.toFixed(2)} s: ${e.raw}. Jump there.`}
        >
          <span className={`block h-[8px] w-[8px] ${e.kind === 'undecoded' ? 'rotate-45' : e.kind === 'on' ? '' : 'rounded-full'} ${color} ring-2 ring-surface transition-transform group-hover:scale-125`} />
          <span className={`mt-[1px] block h-[18px] w-px ${color}`} />
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="tip" sideOffset={4}>
          <div className="font-medium">{verb}</div>
          <div className="font-mono text-[11px]">{e.raw}</div>
          <div className="text-ink-3">
            Lap {fmtLapTime(e.lapT)} · CSV line {e.line}
            {e.clockS !== null ? ` · ${formatClock(e.clockS)}` : ''}
          </div>
          {e.onDroppedRow && <div className="text-warn">Row had no valid position; applied from the next sample.</div>}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}
