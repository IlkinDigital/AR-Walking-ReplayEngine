import type { Lap, LapMarker, QcMessage } from './types'

/**
 * Segment capsule laps from the Start/Stop column (capsule movement state, NOT
 * the overlay). Mirrors legacy split_laps exactly, including labels:
 * a repeated Start closes the open lap one sample earlier as "missing Stop".
 *
 * @param markers per valid sample
 * @param lines   CSV line of each sample, for messages
 * @param hasColumn whether the CSV had a Start/Stop column at all
 */
export function splitLaps(
  markers: readonly LapMarker[],
  lines: ArrayLike<number>,
  hasColumn: boolean,
): { laps: Lap[]; warnings: QcMessage[] } {
  const n = markers.length
  if (!hasColumn) {
    return {
      laps: [{ index: 0, label: 'Entire recording (no lap events)', startIdx: 0, stopIdx: n - 1, complete: false, endReason: 'no-markers' }],
      warnings: [{ level: 'warn', code: 'laps.no-column', text: 'No capsule Start/Stop column. The recording is shown as one segment.' }],
    }
  }
  const laps: Lap[] = []
  const warnings: QcMessage[] = []
  let active: number | null = null
  const push = (start: number, stop: number, complete: boolean, endReason: Lap['endReason']) => {
    const k = laps.length + 1
    laps.push({
      index: laps.length,
      label: complete ? `Lap ${k}` : `Lap ${k} (missing Stop)`,
      startIdx: start,
      stopIdx: stop,
      complete,
      endReason,
    })
  }
  for (let idx = 0; idx < n; idx++) {
    const v = markers[idx]
    if (v === 'start') {
      if (active !== null) {
        push(active, idx - 1, false, 'repeated-start')
        warnings.push({ level: 'warn', code: 'laps.repeated-start', text: `Repeated Start before any Stop; the open lap was closed as incomplete.`, line: lines[idx] })
      }
      active = idx
    } else if (v === 'stop') {
      if (active === null) {
        warnings.push({ level: 'warn', code: 'laps.unmatched-stop', text: 'Stop without a preceding Start was ignored.', line: lines[idx] })
      } else {
        push(active, idx, true, 'stop')
        active = null
      }
    }
  }
  if (active !== null) {
    push(active, n - 1, false, 'end-of-file')
    warnings.push({ level: 'warn', code: 'laps.missing-stop', text: `${laps[laps.length - 1]!.label.replace(' (missing Stop)', '')} has no Stop marker before the file ends; treated as incomplete.` })
  }
  if (!laps.length) {
    laps.push({ index: 0, label: 'Entire recording (no complete lap markers)', startIdx: 0, stopIdx: n - 1, complete: false, endReason: 'no-markers' })
    warnings.push({ level: 'warn', code: 'laps.none', text: 'No Start/Stop pair found. Showing all valid samples as one segment.' })
  }
  return { laps, warnings }
}

/** Lap-relative time (seconds since the lap's first sample). */
export function lapTime(elapsedS: Float64Array, lap: Lap): Float64Array {
  const out = elapsedS.slice(lap.startIdx, lap.stopIdx + 1)
  const t0 = out[0] ?? 0
  for (let i = 0; i < out.length; i++) out[i] = out[i]! - t0
  return out
}
