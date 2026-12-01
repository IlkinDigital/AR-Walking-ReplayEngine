import { useRef } from 'react'
import { useLap, usePlayhead } from '../../state/lapContext'
import { useStudio } from '../../state/store'
import { fmtDuration } from '../../lib/format'

/**
 * The whole recording at a glance: lap segments (click to open) and the
 * overlay-manager state across lap boundaries, so carried-over state is visible.
 */
export function SessionStrip() {
  const { model, overview } = useLap()
  const setLap = useStudio((s) => s.setLap)
  const lapIndex = useStudio((s) => s.lapIndex)
  const head = useRef<HTMLDivElement>(null)
  const d = overview.duration || 1
  const pct = (t: number) => `${(t / d) * 100}%`
  const lapT0 = model.sessionT0

  usePlayhead(model, (t) => {
    if (head.current) head.current.style.left = pct(lapT0 + t)
  })

  return (
    <div className="mt-1.5 flex items-center gap-3">
      <span className="w-[70px] shrink-0 text-[11px] text-ink-3">Recording</span>
      <div className="relative h-[16px] flex-1" role="group" aria-label="Laps in this recording">
        <div className="absolute inset-x-0 top-[7px] h-[2px] rounded bg-line" />
        {overview.unknownIntervals.map(([a, b], i) => (
          <div key={`u${i}`} className="hatch-unknown absolute top-[11px] h-[4px]" style={{ left: pct(a), width: pct(b - a) }} />
        ))}
        {overview.activeIntervals.map(([a, b], i) => (
          <div key={`a${i}`} className="absolute top-[11px] h-[4px] bg-overlay" style={{ left: pct(a), width: pct(b - a) }} />
        ))}
        {overview.laps.map(({ lap, t0, t1 }) => {
          const current = lap.index === lapIndex
          return (
            <button
              key={lap.index}
              type="button"
              onClick={() => setLap(lap.index)}
              aria-current={current ? 'true' : undefined}
              aria-label={`${lap.label}, ${fmtDuration(t1 - t0)}${lap.complete ? '' : ', incomplete'}`}
              title={`${lap.label} · ${fmtDuration(t1 - t0)}`}
              className={`absolute top-[1px] h-[9px] rounded-[2px] border transition-colors ${
                current ? 'border-headset bg-headset/70' : 'border-reference/60 bg-reference/25 hover:bg-reference/45'
              } ${lap.complete ? '' : 'border-dashed'}`}
              style={{ left: pct(t0), width: `max(4px, ${pct(t1 - t0)})` }}
            />
          )
        })}
        <div ref={head} className="pointer-events-none absolute top-0 h-[16px] w-px bg-ink" />
      </div>
      <span className="w-[70px] shrink-0 text-right text-[11px] text-ink-3 num">{fmtDuration(overview.duration)}</span>
    </div>
  )
}
