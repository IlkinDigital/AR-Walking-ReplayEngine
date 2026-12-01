/**
 * Event-accurate overlay state for labchase_replay_v1.
 *
 * Three independent booleans, each a discrete step function of session time
 * (never interpolated):
 *   enabled  — the overlay manager considers the obstruction condition active
 *              (OVERLAY_SHOW / OVERLAY_HIDE)
 *   active   — the selected overlay GameObject is active in the hierarchy
 *              (OVERLAY_VISIBILITY_TOGGLE snapshots; individual flashes)
 *   flashing — the flashing coroutine is running (FLASHING_STOPPED ends it)
 *
 * Event rows carry a snapshot of the applied state. The event type governs the
 * field it is about; other snapshot fields are applied as observations.
 * PHOTON_COMMAND snapshots are NOT applied: commands may describe pending
 * settings that had not yet changed the display.
 *
 * Timestamps describe Unity GameObject state changes, not measured photon onset
 * at the headset display.
 */
import type { QcMessage } from '../types'

export type Tri = -1 | 0 | 1

export interface V1OverlayConfig {
  key: string
  fov: number | null
  /** As recorded: Square / Tall / Wide (or other). */
  aspectRaw: string
  /** UI mapping: Tall → Vertical, Wide → Horizontal. null when unrecognised. */
  orientation: 'Square' | 'Horizontal' | 'Vertical' | null
  eye: string
  screen: string
  periodS: number | null
  /** e.g. "30° · Horizontal · Binocular · BSOD" */
  label: string
}

export function mapAspect(raw: string): V1OverlayConfig['orientation'] {
  const r = raw.trim().toLowerCase()
  if (r === 'square') return 'Square'
  if (r === 'tall') return 'Vertical'
  if (r === 'wide') return 'Horizontal'
  return null
}

/** Session-wide registry so samples and events share config indices. */
export class ConfigRegistry {
  readonly configs: V1OverlayConfig[] = []
  private byKey = new Map<string, number>()

  /** Index for a snapshot; -1 when no config field is recorded at all. */
  index(fov: number, aspect: string, eye: string, screen: string, period: number): number {
    if (!Number.isFinite(fov) && !aspect && !eye && !screen && !Number.isFinite(period)) return -1
    const key = `${Number.isFinite(fov) ? fov : ''}|${aspect}|${eye}|${screen}|${Number.isFinite(period) ? period : ''}`
    let i = this.byKey.get(key)
    if (i === undefined) {
      const orientation = mapAspect(aspect)
      const label = [
        Number.isFinite(fov) ? `${fov}°` : 'FOV ?',
        orientation ?? (aspect || 'aspect ?'),
        eye || 'eye ?',
        screen || 'screen ?',
      ].join(' · ')
      i = this.configs.length
      this.configs.push({ key, fov: Number.isFinite(fov) ? fov : null, aspectRaw: aspect, orientation, eye, screen, periodS: Number.isFinite(period) ? period : null, label })
      this.byKey.set(key, i)
    }
    return i
  }
}

/** Value v[k] holds from t[k] (inclusive) until t[k+1]; before t[0] the value is `initial`. */
export interface StepSeries {
  t: Float64Array
  v: Int16Array
  initial: number
}

export function stepAt(s: StepSeries, time: number): number {
  const t = s.t
  if (!t.length || time < t[0]!) return s.initial
  let lo = 0, hi = t.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (t[mid]! <= time) lo = mid
    else hi = mid - 1
  }
  return s.v[lo]!
}

class StepBuilder {
  t: number[] = []
  v: number[] = []
  constructor(public initial: number) {}
  get current() {
    return this.v.length ? this.v[this.v.length - 1]! : this.initial
  }
  set(time: number, value: number): boolean {
    if (value === this.current) return false
    this.t.push(time)
    this.v.push(value)
    return true
  }
  build(): StepSeries {
    return { t: Float64Array.from(this.t), v: Int16Array.from(this.v), initial: this.initial }
  }
}

export type Interval = [number, number]

/** Intervals where pred(value) holds, clipped to [a, b]. */
export function stepIntervals(s: StepSeries, a: number, b: number, pred: (v: number) => boolean): Interval[] {
  const out: Interval[] = []
  let cur = stepAt(s, a)
  let start = pred(cur) ? a : null
  for (let k = 0; k < s.t.length; k++) {
    const tk = s.t[k]!
    if (tk <= a) continue
    if (tk >= b) break
    const v = s.v[k]!
    if (pred(v) && start === null) start = tk
    else if (!pred(v) && start !== null) {
      if (tk > start) out.push([start, tk])
      start = null
    }
    cur = v
  }
  if (start !== null && b > start) out.push([start, b])
  return out
}

/** Change points inside (a, b]. */
export function stepChanges(s: StepSeries, a: number, b: number): { t: number; from: number; to: number }[] {
  const out: { t: number; from: number; to: number }[] = []
  for (let k = 0; k < s.t.length; k++) {
    const tk = s.t[k]!
    if (tk <= a || tk > b) continue
    out.push({ t: tk, from: k ? s.v[k - 1]! : s.initial, to: s.v[k]! })
  }
  return out
}

export interface OverlaySnapshot {
  enabled: Tri
  active: Tri
  flashing: Tri
  config: number
}

export interface OverlayEventInput {
  t: number
  type: string
  snap: OverlaySnapshot
  line: number
}

export interface OverlaySampleInput {
  t: ArrayLike<number>
  enabled: Int8Array
  active: Int8Array
  flashing: Int8Array
  config: Int16Array
}

export interface OverlayTimeline {
  /** Where the transitions came from. 'samples' = reduced fidelity (no events.csv). */
  source: 'events' | 'samples' | 'none'
  enabled: StepSeries
  active: StepSeries
  flashing: StepSeries
  config: StepSeries
  /** How the state before the first overlay event was established. */
  initialFrom: 'SESSION_STARTED' | 'first-sample' | 'unknown'
  crossCheck: CrossCheck | null
}

export interface CrossCheck {
  compared: number
  toleranceS: number
  mismatches: { enabled: number; active: number; flashing: number }
  /** First few disagreements, session seconds. */
  examples: { t: number; field: 'enabled' | 'active' | 'flashing'; sample: number; events: number }[]
}

export const OVERLAY_EVENTS = new Set(['OVERLAY_SHOW', 'OVERLAY_HIDE', 'OVERLAY_VISIBILITY_TOGGLE', 'FLASHING_STOPPED'])

/**
 * Reconstruct the overlay state from chronologically sorted events. When there
 * are no overlay events (samples-only import), the sample snapshots are used
 * instead and the result is labelled 'samples'.
 */
export function buildOverlayTimeline(events: readonly OverlayEventInput[], samples: OverlaySampleInput | null, sampleDtS: number, messages: QcMessage[], fileName = 'events.csv'): OverlayTimeline {
  const overlayEvents = events.filter((e) => OVERLAY_EVENTS.has(e.type))
  const started = events.find((e) => e.type === 'SESSION_STARTED')
  // No overlay events: the log still defines the state if SESSION_STARTED recorded it
  // (e.g. a control-only session); otherwise fall back to sample snapshots.
  if (!overlayEvents.length && !(started && started.snap.enabled !== -1)) return fromSamples(samples, messages, events.length > 0)

  // Initial state: SESSION_STARTED snapshot, else the first sample's snapshot.
  let init: OverlaySnapshot = { enabled: -1, active: -1, flashing: -1, config: -1 }
  let initialFrom: OverlayTimeline['initialFrom'] = 'unknown'
  const firstOverlayT = overlayEvents.length ? overlayEvents[0]!.t : Infinity
  if (started && started.t <= firstOverlayT && started.snap.enabled !== -1) {
    init = { ...started.snap }
    initialFrom = 'SESSION_STARTED'
  } else if (samples && samples.t.length && samples.t[0]! <= firstOverlayT && samples.enabled[0] !== -1) {
    init = { enabled: samples.enabled[0] as Tri, active: samples.active[0] as Tri, flashing: samples.flashing[0] as Tri, config: samples.config[0]! }
    initialFrom = 'first-sample'
  }
  const en = new StepBuilder(init.enabled)
  const ac = new StepBuilder(init.active)
  const fl = new StepBuilder(init.flashing)
  const cf = new StepBuilder(init.config)

  const conflicts: string[] = []
  let flippedToggles = 0
  for (const e of overlayEvents) {
    const s = e.snap
    // Observations from the snapshot first...
    if (s.enabled !== -1) en.set(e.t, s.enabled)
    if (s.active !== -1) ac.set(e.t, s.active)
    if (s.flashing !== -1) fl.set(e.t, s.flashing)
    if (s.config !== -1 && (e.type === 'OVERLAY_SHOW' || en.current === 1)) cf.set(e.t, s.config)
    // ...then the field the event type is about.
    if (e.type === 'OVERLAY_SHOW') {
      if (s.enabled === 0) conflicts.push(`OVERLAY_SHOW with overlay_enabled=false (line ${e.line})`)
      en.set(e.t, 1)
    } else if (e.type === 'OVERLAY_HIDE') {
      if (s.enabled === 1) conflicts.push(`OVERLAY_HIDE with overlay_enabled=true (line ${e.line})`)
      en.set(e.t, 0)
    } else if (e.type === 'FLASHING_STOPPED') {
      if (s.flashing === 1) conflicts.push(`FLASHING_STOPPED with overlay_flashing=true (line ${e.line})`)
      fl.set(e.t, 0)
    } else if (e.type === 'OVERLAY_VISIBILITY_TOGGLE' && s.active === -1) {
      // No snapshot: the only defensible reading of a toggle is a flip.
      if (ac.current !== -1) ac.set(e.t, ac.current ? 0 : 1)
      flippedToggles++
    }
  }
  if (conflicts.length) {
    messages.push({ level: 'warn', code: 'overlay.snapshot-conflict', file: fileName, text: `${conflicts.length} overlay event snapshot${conflicts.length > 1 ? 's disagree' : ' disagrees'} with the event type; the event type was applied (${conflicts.slice(0, 2).join('; ')}).` })
  }
  if (flippedToggles) {
    messages.push({ level: 'warn', code: 'overlay.toggle-no-snapshot', file: fileName, text: `${flippedToggles} OVERLAY_VISIBILITY_TOGGLE event${flippedToggles > 1 ? 's have' : ' has'} no overlay_gameobject_active snapshot; the GameObject state was inferred by flipping the previous state.` })
  }
  const timeline: OverlayTimeline = { source: 'events', enabled: en.build(), active: ac.build(), flashing: fl.build(), config: cf.build(), initialFrom, crossCheck: null }
  if (samples) timeline.crossCheck = crossCheck(timeline, samples, overlayEvents, sampleDtS, messages)
  return timeline
}

function fromSamples(samples: OverlaySampleInput | null, messages: QcMessage[], hadEvents: boolean): OverlayTimeline {
  const empty = (): StepSeries => ({ t: new Float64Array(0), v: new Int16Array(0), initial: -1 })
  if (!samples || !samples.t.length) return { source: 'none', enabled: empty(), active: empty(), flashing: empty(), config: empty(), initialFrom: 'unknown', crossCheck: null }
  const en = new StepBuilder(-1), ac = new StepBuilder(-1), fl = new StepBuilder(-1), cf = new StepBuilder(-1)
  for (let i = 0; i < samples.t.length; i++) {
    const t = samples.t[i]!
    en.set(t, samples.enabled[i]!)
    ac.set(t, samples.active[i]!)
    fl.set(t, samples.flashing[i]!)
    if (samples.enabled[i] === 1) cf.set(t, samples.config[i]!)
  }
  messages.push({
    level: 'warn',
    code: 'overlay.from-samples',
    text: hadEvents
      ? 'events.csv contains no overlay events. Overlay state is taken from samples.csv snapshots, so transitions are only resolved to sample times (≈20 ms at 50 Hz) and brief flashes between samples can be missed.'
      : 'No events.csv: overlay state is taken from samples.csv snapshots, so transitions are only resolved to sample times (≈20 ms at 50 Hz) and brief flashes between samples can be missed.',
  })
  return { source: 'samples', enabled: en.build(), active: ac.build(), flashing: fl.build(), config: cf.build(), initialFrom: 'first-sample', crossCheck: null }
}

/**
 * Compare each sample's snapshot with the event-derived state at its time.
 * Samples within `tol` of a recorded transition of that field are skipped,
 * because event and sample order within one frame is not defined.
 */
function crossCheck(tl: OverlayTimeline, s: OverlaySampleInput, overlayEvents: readonly OverlayEventInput[], dt: number, messages: QcMessage[]): CrossCheck {
  const tol = Math.max(0.03, 1.5 * (Number.isFinite(dt) ? dt : 0.02))
  const eventTimes = overlayEvents.map((e) => e.t)
  const nearEvent = (t: number) => {
    if (!eventTimes.length) return false
    // eventTimes is sorted; binary search for the closest.
    let lo = 0, hi = eventTimes.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (eventTimes[mid]! < t) lo = mid + 1
      else hi = mid
    }
    const a = eventTimes[lo]!, b = lo ? eventTimes[lo - 1]! : Infinity
    return Math.min(Math.abs(a - t), Math.abs(b - t)) <= tol
  }
  const mm = { enabled: 0, active: 0, flashing: 0 }
  const examples: CrossCheck['examples'] = []
  let compared = 0
  for (let i = 0; i < s.t.length; i++) {
    const t = s.t[i]!
    if (nearEvent(t)) continue
    compared++
    const fields: ['enabled' | 'active' | 'flashing', Int8Array, StepSeries][] = [
      ['enabled', s.enabled, tl.enabled],
      ['active', s.active, tl.active],
      ['flashing', s.flashing, tl.flashing],
    ]
    for (const [name, arr, series] of fields) {
      const sv = arr[i]!
      const ev = stepAt(series, t)
      if (sv === -1 || ev === -1 || sv === ev) continue
      mm[name]++
      if (examples.length < 5) examples.push({ t, field: name, sample: sv, events: ev })
    }
  }
  const total = mm.enabled + mm.active + mm.flashing
  if (total) {
    messages.push({
      level: 'warn',
      code: 'overlay.cross-check',
      text: `Overlay cross-check: ${total.toLocaleString()} sample snapshot value${total > 1 ? 's' : ''} disagree with the event-derived state more than ${(tol * 1000).toFixed(0)} ms from any overlay event (enabled ${mm.enabled}, GameObject ${mm.active}, flashing ${mm.flashing}). The event timeline is shown; check events.csv for missing events.`,
    })
  } else if (compared) {
    messages.push({ level: 'info', code: 'overlay.cross-check-ok', text: `Overlay cross-check: all ${compared.toLocaleString()} sample snapshots away from transitions agree with the event-derived state.` })
  }
  return { compared, toleranceS: tol, mismatches: mm, examples }
}
