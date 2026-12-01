import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { buildLapModel, buildSessionOverview, buildV1Overview, type LapModel, type SessionOverview } from './lapModel'
import { buildV1LapModel } from './lapModelV1'
import { selectRecordedTarget, useStudio } from './store'
import { playback, type TransportSnapshot } from '../playback/controller'
import { cursorAt, type SampleCursor } from '../playback/sampling'

interface LapCtx {
  model: LapModel
  overview: SessionOverview
}
const Ctx = createContext<LapCtx | null>(null)

/** The model currently on screen, for code outside React (keyboard shortcuts). */
export const currentModel: { current: LapModel | null } = { current: null }

/** Builds the derived lap model once per (session, lap, track, target) and loads the clock. */
export function LapProvider({ children }: { children: ReactNode }) {
  const session = useStudio((s) => s.session)
  const v1 = useStudio((s) => s.v1)
  const laps = useStudio((s) => s.laps)
  const lapIndex = useStudio((s) => s.lapIndex)
  const track = useStudio((s) => s.track)
  const target = useStudio(selectRecordedTarget)
  const alignment = useStudio((s) => s.alignment)
  const nominalTrack = useStudio((s) => s.nominalTrack)

  const overview = useMemo(() => (v1 ? buildV1Overview(v1) : session ? buildSessionOverview(session, laps) : null), [v1, session, laps])
  const model = useMemo(() => {
    if (v1) {
      const lap = v1.laps[lapIndex]
      return lap ? buildV1LapModel(v1, lap, { nominalTrackFallback: nominalTrack }) : null
    }
    const lap = laps[lapIndex]
    return session && lap ? buildLapModel(session, lap, track, target, alignment) : null
  }, [v1, session, laps, lapIndex, track, target, alignment, nominalTrack])
  currentModel.current = model

  // Reset the clock only when the lap itself changes, not when a track is added.
  const lapKey = v1 && laps[lapIndex] ? `v1:${v1.sessionId}:${v1.samples.n}:${lapIndex}` : session && laps[lapIndex] ? `${session.source.fileName}:${session.n}:${laps[lapIndex]!.startIdx}` : ''
  const durationRef = useRef(0)
  durationRef.current = model?.duration ?? 0
  useEffect(() => {
    playback.load(durationRef.current)
  }, [lapKey])

  if (!model || !overview) return null
  return <Ctx.Provider value={{ model, overview }}>{children}</Ctx.Provider>
}

export function useLap(): LapCtx {
  const v = useContext(Ctx)
  if (!v) throw new Error('useLap outside LapProvider')
  return v
}

export function useTransport(): TransportSnapshot {
  return useSyncExternalStore(playback.subscribeState, playback.getSnapshot)
}

/**
 * Subscribe a callback to every clock change without re-rendering. The callback
 * receives the time and a cursor into the current lap's samples.
 */
export function usePlayhead(model: LapModel, fn: (t: number, c: SampleCursor) => void) {
  const fnRef = useRef(fn)
  fnRef.current = fn
  useEffect(() => {
    const c: SampleCursor = { i: 0, f: 0 }
    const run = (t: number) => fnRef.current(t, cursorAt(model.t, t, c))
    run(playback.time)
    return playback.subscribeTime(run)
  }, [model])
}

/**
 * React state that changes only when `key(t, cursor)` changes. Use for
 * discrete readouts such as overlay state, never for continuous values.
 */
export function usePlayheadKey<T>(model: LapModel, key: (t: number, c: SampleCursor) => T): T {
  const [v, setV] = useState<T>(() => key(playback.time, cursorAt(model.t, playback.time)))
  usePlayhead(model, (t, c) => {
    const next = key(t, c)
    setV((prev) => (Object.is(prev, next) ? prev : next))
  })
  return v
}
