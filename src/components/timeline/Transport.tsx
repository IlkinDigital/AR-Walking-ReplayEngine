import { useRef } from 'react'
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Pause, Play, SkipBack, SkipForward, StepBack, StepForward } from 'lucide-react'
import { Tooltip } from 'radix-ui'
import { playback, SPEEDS } from '../../playback/controller'
import { indexAt } from '../../playback/sampling'
import { useLap, usePlayhead, useTransport } from '../../state/lapContext'
import type { LapModel } from '../../state/lapModel'
import { useStudio } from '../../state/store'
import { formatClock } from '../../data/clock'
import { fmtLapTime } from '../../lib/format'
import { LapTape } from './LapTape'
import { LapTapeV1 } from './LapTapeV1'
import { SessionStrip } from './SessionStrip'

/** Exact sample-to-sample stepping, independent of frame rate. */
export function stepSample(model: LapModel, dir: 1 | -1) {
  const t = playback.time
  const i = indexAt(model.t, t)
  let target: number
  if (dir > 0) target = model.t[Math.min(model.n - 1, model.t[i]! > t ? i : i + 1)]!
  else target = model.t[i]! < t - 1e-9 ? model.t[i]! : model.t[Math.max(0, i - 1)]!
  playback.pause()
  playback.seek(target)
}

/** Recorded event times for jumping: v1 events, else legacy overlay markers. */
function eventTimes(model: LapModel): number[] {
  if (model.v1) return model.v1.events.map((e) => e.lapT).filter((t) => t >= 0 && t <= model.duration)
  return model.events.map((e) => e.lapT)
}

/** Jump to the previous / next recorded event (strictly before / after the playhead). */
export function jumpEvent(model: LapModel, dir: 1 | -1) {
  const t = playback.time
  const times = eventTimes(model).sort((a, b) => a - b)
  const target = dir > 0 ? times.find((x) => x > t + 1e-6) : [...times].reverse().find((x) => x < t - 1e-6)
  if (target === undefined) return
  playback.pause()
  playback.seek(target)
}

/** `lanes` false collapses the timeline to the controls and the scrubber. */
export function Transport({ lanes = true }: { lanes?: boolean }) {
  const { model } = useLap()
  const tr = useTransport()
  const laps = useStudio((s) => s.laps)
  const lapIndex = useStudio((s) => s.lapIndex)
  const setLap = useStudio((s) => s.setLap)
  const timeRef = useRef<HTMLSpanElement>(null)
  const clockRef = useRef<HTMLSpanElement>(null)
  const sampleRef = useRef<HTMLSpanElement>(null)
  const wasPlaying = useRef(false)
  const scrub = useRef<HTMLInputElement>(null)

  usePlayhead(model, (t, c) => {
    if (timeRef.current) timeRef.current.textContent = fmtLapTime(t)
    if (clockRef.current) {
      // v1: the canonical session clock elapsed_s; legacy: the Quest wall clock.
      if (model.v1) clockRef.current.textContent = `${(model.v1.t0 + t).toFixed(3)} s`
      else {
        const a = model.clockS[c.i]!, b = model.clockS[Math.min(model.n - 1, c.i + 1)]!
        clockRef.current.textContent = formatClock(a + (b - a) * c.f)
      }
    }
    if (sampleRef.current) sampleRef.current.textContent = `${c.i + 1} / ${model.n}`
    if (scrub.current && document.activeElement !== scrub.current) scrub.current.value = String(t)
    scrub.current?.setAttribute('aria-valuetext', `${t.toFixed(2)} seconds of ${model.duration.toFixed(2)}`)
  })

  const lap = laps[lapIndex]!
  return (
    <div className="px-4 pb-2.5 pt-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-1" role="group" aria-label="Playback">
          <IconButton label="Jump to lap start (Home)" onClick={() => { playback.pause(); playback.seek(0) }}>
            <SkipBack size={15} />
          </IconButton>
          <IconButton label="Previous sample (←)" onClick={() => stepSample(model, -1)}>
            <StepBack size={15} />
          </IconButton>
          <button
            type="button"
            className="btn btn--primary btn--icon"
            style={{ width: 30, height: 26 }}
            onClick={() => playback.toggle()}
            aria-label={tr.playing ? 'Pause (Space)' : 'Play (Space)'}
          >
            {tr.playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}
          </button>
          <IconButton label="Next sample (→)" onClick={() => stepSample(model, 1)}>
            <StepForward size={15} />
          </IconButton>
          <IconButton label="Jump to lap end (End)" onClick={() => { playback.pause(); playback.seek(model.duration) }}>
            <SkipForward size={15} />
          </IconButton>
          <span className="mx-1 h-5 w-px bg-line" />
          <IconButton label="Previous event (,)" onClick={() => jumpEvent(model, -1)}>
            <ChevronsLeft size={15} />
          </IconButton>
          <IconButton label="Next event (.)" onClick={() => jumpEvent(model, 1)}>
            <ChevronsRight size={15} />
          </IconButton>
        </div>

        <div className="flex items-baseline gap-2 num">
          <span ref={timeRef} className="font-mono text-[16px] font-medium text-ink-strong" aria-live="off">
            0:00.00
          </span>
          <span className="text-ink-3">/ {fmtLapTime(model.duration)}</span>
        </div>
        <div className="hidden items-baseline gap-3 text-[12px] text-ink-3 md:flex">
          <span>
            {model.v1 ? 'Session elapsed_s' : 'Quest clock'} <span ref={clockRef} className="font-mono text-[11.5px] text-ink-2">—</span>
          </span>
          <span>
            Sample <span ref={sampleRef} className="num text-ink-2">—</span>
          </span>
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-3">
          <div className="seg" role="radiogroup" aria-label="Playback speed">
            {SPEEDS.map((s) => (
              <button key={s} type="button" role="radio" aria-checked={tr.rate === s} onClick={() => playback.setRate(s)}>
                {s}×
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1" role="group" aria-label="Lap">
            <IconButton label="Previous lap (P)" disabled={lapIndex === 0} onClick={() => setLap(lapIndex - 1)}>
              <ChevronLeft size={16} />
            </IconButton>
            <span className="min-w-[96px] text-center text-[12.5px] font-medium">
              {lap.label.replace(' (missing Stop)', '')}
              <span className="text-ink-3"> · {lapIndex + 1}/{laps.length}</span>
            </span>
            <IconButton label="Next lap (N)" disabled={lapIndex >= laps.length - 1} onClick={() => setLap(lapIndex + 1)}>
              <ChevronRight size={16} />
            </IconButton>
          </div>
        </div>
      </div>

      {/* Inset so lap time lines up exactly with the chart's time axis below. */}
      <div className="relative mt-2 ml-[31px] mr-[-9px]">
        {!lanes ? null : model.v1 ? (
          <LapTapeV1 />
        ) : (
          <>
            <span className="absolute -left-[31px] top-[13px] w-[34px] text-[10px] leading-[12px] text-ink-3">Overlay</span>
            <LapTape />
          </>
        )}
        <input
          ref={scrub}
          className="scrubber"
          type="range"
          min={0}
          max={model.duration}
          step={0.001}
          defaultValue={0}
          aria-label="Lap time"
          onPointerDown={() => {
            wasPlaying.current = playback.playing
            playback.pause()
          }}
          onPointerUp={() => {
            if (wasPlaying.current) playback.play()
            wasPlaying.current = false
          }}
          onInput={(e) => playback.seek(Number((e.target as HTMLInputElement).value))}
        />
        {lanes && <TimeTicks duration={model.duration} />}
      </div>
      {lanes && <SessionStrip />}
    </div>
  )
}

function TimeTicks({ duration }: { duration: number }) {
  const step = [1, 2, 5, 10, 15, 30, 60, 120].find((s) => duration / s <= 8) ?? 300
  const ticks: number[] = []
  for (let t = 0; t <= duration + 1e-9; t += step) ticks.push(t)
  return (
    <div className="relative mx-[7px] h-4 text-[10.5px] text-ink-3 num" aria-hidden>
      {ticks.map((t) => (
        <span key={t} className="absolute -translate-x-1/2" style={{ left: `${(t / duration) * 100}%` }}>
          {fmtLapTime(t).replace(/\.00$/, '')}
        </span>
      ))}
    </div>
  )
}

export function IconButton({ label, children, onClick, disabled, pressed }: { label: string; children: React.ReactNode; onClick: () => void; disabled?: boolean; pressed?: boolean }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button type="button" className="btn btn--quiet btn--icon" aria-label={label} aria-pressed={pressed} onClick={onClick} disabled={disabled}>
          {children}
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="tip" sideOffset={6}>
          {label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}
