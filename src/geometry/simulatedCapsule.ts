import { travelLoop, type Corners } from './track'
import { TRACK, type TravelDirection } from './trackConfig'

/** 8 ft. Equals TRACK.capsuleStart.x for the LabChase track. */
export const LEGACY_START_OFFSET = 2.4384

/**
 * ILLUSTRATIVE ONLY. Constant-speed capsule derived from legacy
 * constant_speed_capsule: it starts `offset` along the longer side adjacent to
 * Corner0 (for the LabChase track: TRACK.capsuleStart = (2.4384, 0)), goes once
 * round the perimeter in `direction`, and finishes where it started at the
 * lap's last sample.
 *
 * Direction defaults to the experiment's (TRACK.direction, counter-clockwise),
 * so the capsule heads away from Corner0 along +X toward Corner3. The legacy
 * Python always followed the corner listing order, which for this track is
 * clockwise; pass 'clockwise' to reproduce it.
 *
 * Real LabChase changes speed at random, so this must never feed a metric.
 * Returns interleaved x,y,z per lap sample (y = 0).
 */
export function constantSpeedCapsule(
  lapT: Float64Array,
  c: Corners,
  offset = LEGACY_START_OFFSET,
  direction: TravelDirection = TRACK.direction,
): Float64Array {
  const d = (a: [number, number], b: [number, number]) => Math.hypot(b[0] - a[0], b[1] - a[1])
  const l01 = d(c[0]!, c[1]!)
  const l30 = d(c[3]!, c[0]!)
  if (Math.abs(l01 - l30) < 1e-6 || Math.max(l01, l30) <= offset) {
    throw new Error('The simulated capsule needs unequal adjacent sides that are longer than the 2.4384 start offset.')
  }
  // Start on the longer side adjacent to Corner0 (legacy rule).
  const nb = l01 > l30 ? c[1]! : c[3]!
  const len = d(c[0]!, nb)
  const start: [number, number] = [c[0]![0] + ((nb[0] - c[0]![0]) / len) * offset, c[0]![1] + ((nb[1] - c[0]![1]) / len) * offset]

  // Corners in travel order from Corner0: [C0, n1, n2, n3].
  const loop = travelLoop(c, direction).map((p) => [p.x, p.z] as [number, number])
  const startsTowardN1 = loop[1]![0] === nb[0] && loop[1]![1] === nb[1]
  const travel: [number, number][] = startsTowardN1
    ? [start, loop[1]!, loop[2]!, loop[3]!, loop[0]!, start] // heading away from Corner0
    : [start, loop[0]!, loop[1]!, loop[2]!, loop[3]!, start] // heading back through Corner0 first

  const ends = [0]
  for (let i = 1; i < travel.length; i++) ends.push(ends[i - 1]! + d(travel[i - 1]!, travel[i]!))
  const total = ends[ends.length - 1]!
  const tEnd = lapT[lapT.length - 1] ?? 0
  const out = new Float64Array(lapT.length * 3)
  for (let k = 0; k < lapT.length; k++) {
    const frac = tEnd <= 0 ? 0 : Math.min(1, Math.max(0, lapT[k]! / tEnd))
    const s = frac * total
    let i = 1
    while (i < ends.length - 1 && ends[i]! < s) i++
    const seg = ends[i]! - ends[i - 1]!
    const u = seg > 0 ? (s - ends[i - 1]!) / seg : 0
    out[k * 3] = travel[i - 1]![0] + u * (travel[i]![0] - travel[i - 1]![0])
    out[k * 3 + 1] = 0
    out[k * 3 + 2] = travel[i - 1]![1] + u * (travel[i]![1] - travel[i - 1]![1])
  }
  return out
}
