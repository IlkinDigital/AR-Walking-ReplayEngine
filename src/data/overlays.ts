import type {
  Lap,
  OverlayConfig,
  OverlayEvent,
  OverlayEyes,
  OverlayOrientation,
  OverlayScreen,
  OverlayStream,
} from './types'

/**
 * Same grammar as legacy OVERLAY_RE: optional BSOD/White, FOV, orientation,
 * eye mode, Start/Stop. Matched case-insensitively after removing spaces.
 * Start/Stop is the overlay MANAGER show/hide state, never a single blink.
 */
const OVERLAY_RE = /^(BSOD|White)?(30|45|60|70|80|90)(Vertical|Horizontal|Square)(Monocular|Binocular)(Start|Stop)$/i

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase()

export interface DecodedMarker {
  config: Omit<OverlayConfig, 'label'>
  on: boolean
}

export function decodeOverlayMarker(raw: string): DecodedMarker | null {
  const m = OVERLAY_RE.exec(raw.replaceAll(' ', ''))
  if (!m) return null
  const screen = (m[1] ? m[1].toUpperCase() : 'UNSPECIFIED') as OverlayScreen
  return {
    config: {
      fov: Number(m[2]),
      orientation: cap(m[3]!) as OverlayOrientation,
      eyes: cap(m[4]!) as OverlayEyes,
      screen,
    },
    on: m[5]!.toLowerCase() === 'start',
  }
}

export function configLabel(c: Omit<OverlayConfig, 'label'>): string {
  return `${c.fov}° ${c.orientation} · ${c.eyes} · ${c.screen}`
}

/** One Flashing cell from the full CSV, before rows are dropped. */
export interface FlashingCell {
  line: number
  text: string
  clockS: number
  /** Index of the valid sample this row became, or -1 if the row was dropped. */
  sampleIndex: number
}

/**
 * Decode the overlay-manager state over the FULL recording and carry it
 * forward. Events on rows that were dropped (invalid position) still change the
 * state from the next valid sample onward, and are flagged.
 */
export function decodeOverlayStream(cells: readonly FlashingCell[], n: number): OverlayStream {
  const configs: OverlayConfig[] = []
  const configKey = new Map<string, number>()
  const events: OverlayEvent[] = []
  const configIndex = new Int16Array(n).fill(-1)
  const state = new Int8Array(n).fill(-1)
  const uncertain = new Uint8Array(n)

  let curConfig = -1
  let curState: -1 | 0 | 1 = -1
  let curUncertain = 0
  let nextSample = 0

  const fillUntil = (end: number) => {
    for (; nextSample < end && nextSample < n; nextSample++) {
      configIndex[nextSample] = curConfig
      state[nextSample] = curState
      uncertain[nextSample] = curUncertain
    }
  }

  // Index of the next valid sample for rows that were dropped.
  let followingValid = 0
  for (let r = 0; r < cells.length; r++) {
    const cell = cells[r]!
    if (cell.sampleIndex >= 0) {
      fillUntil(cell.sampleIndex)
      followingValid = cell.sampleIndex
    } else {
      followingValid = nextSample
    }
    const text = cell.text.trim()
    if (text) {
      const decoded = decodeOverlayMarker(text)
      let idx = -1
      if (decoded) {
        const label = configLabel(decoded.config)
        idx = configKey.get(label) ?? -1
        if (idx < 0) {
          idx = configs.length
          configs.push({ ...decoded.config, label })
          configKey.set(label, idx)
        }
        curConfig = idx
        curState = decoded.on ? 1 : 0
        curUncertain = 0
      } else {
        curUncertain = 1
      }
      events.push({
        line: cell.line,
        sampleIndex: cell.sampleIndex >= 0 ? cell.sampleIndex : followingValid,
        clockS: Number.isFinite(cell.clockS) ? cell.clockS : null,
        raw: text,
        kind: decoded ? (decoded.on ? 'on' : 'off') : 'undecoded',
        configIndex: idx,
        onDroppedRow: cell.sampleIndex < 0,
      })
    }
    if (cell.sampleIndex >= 0) {
      // The event row's own sample already reflects its event (legacy rule).
      configIndex[cell.sampleIndex] = curConfig
      state[cell.sampleIndex] = curState
      uncertain[cell.sampleIndex] = curUncertain
      nextSample = cell.sampleIndex + 1
    }
  }
  fillUntil(n)
  return { configs, events, configIndex, state, uncertain }
}

export type Interval = [number, number]

/**
 * Overlay-active intervals in a time base (lap or session time). Unknown state
 * counts as not active, exactly as the legacy overlay_intervals did.
 */
export function stateIntervals(
  t: ArrayLike<number>,
  flags: ArrayLike<number>,
  predicate: (v: number) => boolean,
): Interval[] {
  const out: Interval[] = []
  let start: number | null = null
  for (let i = 0; i < t.length; i++) {
    const on = predicate(flags[i]!)
    if (on && start === null) start = t[i]!
    if (start !== null && !on) {
      if (t[i]! > start) out.push([start, t[i]!])
      start = null
    }
  }
  const last = t.length ? t[t.length - 1]! : 0
  if (start !== null && last > start) out.push([start, last])
  return out
}

export interface OverlaySummary {
  /** Most frequent config while active, else most frequent known config. */
  configuration: string
  config: OverlayConfig | null
  known: boolean
  multiple: boolean
  configHistory: string[]
  activeS: number
  intervals: Interval[]
  unknownIntervals: Interval[]
  uncertainIntervals: Interval[]
  /** Decoded ON/OFF events whose sample falls inside the lap. */
  events: number
  undecodedEvents: number
  /** State carried in from before the lap, if any decoded event preceded it. */
  carriedIn: { state: 0 | 1; event: OverlayEvent } | null
}

export const UNKNOWN_CONFIGURATION = 'Unknown: no decodable state'

export function summarizeLapOverlay(stream: OverlayStream, lap: Lap, lapTime: ArrayLike<number>): OverlaySummary {
  const { startIdx: a, stopIdx: b } = lap
  const n = b - a + 1
  const stateSlice = stream.state.subarray(a, b + 1)
  const cfgSlice = stream.configIndex.subarray(a, b + 1)
  const unc = stream.uncertain.subarray(a, b + 1)

  const activeCounts = new Map<number, number>()
  const knownCounts = new Map<number, number>()
  const history: number[] = []
  for (let i = 0; i < n; i++) {
    const c = cfgSlice[i]!
    if (c < 0) continue
    knownCounts.set(c, (knownCounts.get(c) ?? 0) + 1)
    if (stateSlice[i] === 1) activeCounts.set(c, (activeCounts.get(c) ?? 0) + 1)
    if (!history.includes(c)) history.push(c)
  }
  const pick = activeCounts.size ? activeCounts : knownCounts
  let best = -1
  let bestCount = -1
  // Ties resolve to the first-seen configuration (Map preserves insertion order).
  for (const [c, count] of pick) {
    if (count > bestCount) {
      best = c
      bestCount = count
    }
  }
  const config = best >= 0 ? stream.configs[best]! : null
  const intervals = stateIntervals(lapTime, stateSlice, (v) => v === 1)
  const unknownIntervals = stateIntervals(lapTime, stateSlice, (v) => v === -1)
  const uncertainIntervals = stateIntervals(lapTime, unc, (v) => v === 1)

  let events = 0
  let undecoded = 0
  let lastBefore: OverlayEvent | null = null
  for (const ev of stream.events) {
    if (ev.sampleIndex < a) {
      if (ev.kind !== 'undecoded') lastBefore = ev
    } else if (ev.sampleIndex <= b) {
      if (ev.kind === 'undecoded') undecoded++
      else events++
    }
  }
  const carriedIn =
    lastBefore && stateSlice[0] !== -1 && (stateSlice[0] === 0 || stateSlice[0] === 1)
      ? { state: stateSlice[0] as 0 | 1, event: lastBefore }
      : null

  return {
    configuration: config ? config.label : UNKNOWN_CONFIGURATION,
    config,
    known: config !== null,
    multiple: history.length > 1,
    configHistory: history.map((c) => stream.configs[c]!.label),
    activeS: intervals.reduce((s, [x, y]) => s + (y - x), 0),
    intervals,
    unknownIntervals,
    uncertainIntervals,
    events,
    undecodedEvents: undecoded,
    carriedIn,
  }
}
