import { useMemo, useRef } from 'react'
import { useLap, usePlayhead } from '../../state/lapContext'
import { useStudio } from '../../state/store'
import { lerpAt } from '../../playback/sampling'
import { COORDINATE_SYSTEM, extentOf, TRACK, type Extent } from '../../geometry/coordinates'
import { closestReference, type Corners } from '../../geometry/track'
import { fmtNum } from '../../lib/format'
import type { Session } from '../../data/types'

/** Fraction of positions within `tol` metres of the route. */
function shareWithin(dist: Float64Array, tol: number) {
  let n = 0, k = 0
  for (const d of dist) {
    if (!Number.isFinite(d)) continue
    n++
    if (d <= tol) k++
  }
  return n ? k / n : Number.NaN
}

/**
 * Plain-language observations about how the recorded extent compares with the
 * track. These are hypotheses for a human to check; nothing is corrected.
 */
export function coordinateObservations(e: Extent, corners: Corners, within1m: number): string[] {
  const xs = corners.map((c) => c[0]), zs = corners.map((c) => c[1])
  const tMinX = Math.min(...xs), tMaxX = Math.max(...xs), tMinZ = Math.min(...zs), tMaxZ = Math.max(...zs)
  const tw = tMaxX - tMinX, td = tMaxZ - tMinZ
  const sw = e.maxX - e.minX, sd = e.maxZ - e.minZ
  const out: string[] = []
  if (!Number.isFinite(sw) || !Number.isFinite(sd)) return out
  if (within1m >= 0.8) out.push(`${Math.round(within1m * 100)}% of samples are within 1 m of the route, so the recording and the track appear to share one frame.`)
  if (e.maxX < tMinX + 0.25 * tw && e.minX < tMinX - 0.25 * tw) {
    out.push('Most recorded X values are negative, while the track spans positive X. A Corner0 transform rotated about Y (for example 180°) or a mirrored X axis would produce this.')
  }
  if (e.maxZ < tMinZ + 0.25 * td && e.minZ < tMinZ - 0.25 * td) {
    out.push('Most recorded Z values are negative, while the track spans positive Z. A rotated Corner0 transform or a mirrored Z axis would produce this.')
  }
  const swapped = Math.abs(sw - td) < 0.2 * td && Math.abs(sd - tw) < 0.2 * tw && Math.abs(sw - tw) > 0.3 * tw
  if (swapped) out.push('The recorded X and Z spans match the track’s Z and X spans. That is the signature of a 90° rotation between the recording frame and this track.')
  if (sw > 1.6 * tw || sd > 1.6 * td) out.push('The recording covers a much larger area than the track. Check the track layout or a scale on the Corner0 transform.')
  if (within1m < 0.5 && sw < 0.5 * tw && sd < 0.5 * td && sw > 1) out.push('The recording covers much less than one lap of this track, or uses a smaller layout.')
  if (within1m < 0.5 && !out.length) out.push(`Only ${Math.round(within1m * 100)}% of samples are within 1 m of the route. The session may have used a different track position or layout.`)
  return out
}

export function DiagnosticsSection() {
  const { model } = useLap()
  const session = useStudio((s) => s.session)!
  const track = useStudio((s) => s.track)
  const alignment = useStudio((s) => s.alignment)
  const setAlignment = useStudio((s) => s.setAlignment)
  const resetAlignment = useStudio((s) => s.resetAlignment)
  const curRaw = useRef<HTMLElement>(null)
  const curAligned = useRef<HTMLElement>(null)

  const sessionExtent = useMemo(() => extentOf(session.position.x, session.position.y, session.position.z), [session])
  const fit = useMemo(() => {
    const ref = closestReference(session.position.x, session.position.z, track.corners)
    const lapRef = model.reference
    const within1 = shareWithin(ref.dist, 1)
    return {
      sessionWithin1: within1,
      sessionWithin3: shareWithin(ref.dist, 3),
      lapWithin1: lapRef ? shareWithin(lapRef.dist, 1) : Number.NaN,
      observations: coordinateObservations(sessionExtent, track.corners, within1),
    }
  }, [session, track, model.reference, sessionExtent])

  usePlayhead(model, (_t, c) => {
    if (curRaw.current) curRaw.current.textContent = `${fmtNum(lerpAt(model.x, c), 2)}, ${fmtNum(lerpAt(model.y, c), 2)}, ${fmtNum(lerpAt(model.z, c), 2)}`
    if (curAligned.current) curAligned.current.textContent = model.view.aligned ? `${fmtNum(lerpAt(model.view.x, c), 2)}, ${fmtNum(lerpAt(model.view.z, c), 2)}` : 'off'
  })

  const e = model.rawExtent
  const n = model.n - 1
  const xyz = (i: number) => `${fmtNum(model.x[i]!, 2)}, ${fmtNum(model.y[i]!, 2)}, ${fmtNum(model.z[i]!, 2)}`

  return (
    <section className="section">
      <details>
        <summary className="section-head cursor-pointer">
          Coordinate diagnostics
          {alignment.enabled ? <span className="tag tag--sim">alignment on</span> : fit.observations.length && fit.sessionWithin1 < 0.8 ? <span className="tag text-warn">check frame</span> : null}
        </summary>

        <MiniMap session={session} corners={track.corners} lapRange={[model.i0, model.i0 + model.n]} />

        <dl className="kv mt-3 text-[12px]">
          <dt>Coordinate system</dt>
          <dd>{COORDINATE_SYSTEM.name}</dd>
          <dt>Axes</dt>
          <dd>X/Z ground, +Y up, metres</dd>
          <dt>Track</dt>
          <dd>
            {fmtNum(Math.abs(track.corners[3]![0] - track.corners[0]![0]), 3)} × {fmtNum(Math.abs(track.corners[1]![1] - track.corners[0]![1]), 3)} m{track.source === 'custom' ? ' (custom)' : ''}
          </dd>
          <dt>Corners</dt>
          <dd className="num text-[11.5px]">{track.corners.map(([x, z]) => `(${x}, ${z})`).join(' ')}</dd>
          <dt>Capsule start</dt>
          <dd>
            ({TRACK.capsuleStart.x}, {TRACK.capsuleStart.z})
          </dd>
        </dl>

        <p className="mb-1 mt-3 text-[11.5px] text-ink-3">Recorded headset, raw (this lap · whole file)</p>
        <dl className="kv text-[12px]">
          <dt>X min / max</dt>
          <dd>
            {fmtNum(e.minX, 2)} / {fmtNum(e.maxX, 2)} · <span className="text-ink-3">{fmtNum(sessionExtent.minX, 2)} / {fmtNum(sessionExtent.maxX, 2)}</span>
          </dd>
          <dt>Z min / max</dt>
          <dd>
            {fmtNum(e.minZ, 2)} / {fmtNum(e.maxZ, 2)} · <span className="text-ink-3">{fmtNum(sessionExtent.minZ, 2)} / {fmtNum(sessionExtent.maxZ, 2)}</span>
          </dd>
          <dt>Y min / max</dt>
          <dd>
            {fmtNum(e.minY, 2)} / {fmtNum(e.maxY, 2)}
          </dd>
          <dt>Lap start (x, y, z)</dt>
          <dd>{xyz(0)}</dd>
          <dt>Lap end (x, y, z)</dt>
          <dd>{xyz(n)}</dd>
          <dt>Now (x, y, z)</dt>
          <dd ref={curRaw}>—</dd>
          <dt>Now, aligned (x, z)</dt>
          <dd ref={curAligned} className={alignment.enabled ? 'text-illustrative' : 'text-ink-3'}>
            off
          </dd>
          <dt>Within 1 m of route</dt>
          <dd>
            {fmtNum(fit.lapWithin1 * 100, 0)}% lap · <span className="text-ink-3">{fmtNum(fit.sessionWithin1 * 100, 0)}% file</span>
          </dd>
          <dt>Within 3 m of route</dt>
          <dd>{fmtNum(fit.sessionWithin3 * 100, 0)}% file</dd>
        </dl>

        {fit.observations.length > 0 && (
          <ul className={`callout mt-2 space-y-1 ${fit.sessionWithin1 < 0.8 ? 'callout--warn' : ''}`}>
            {fit.observations.map((o) => (
              <li key={o}>{o}</li>
            ))}
            {fit.sessionWithin1 < 0.8 && <li className="text-ink-3">Nothing is corrected automatically. The values above are as recorded.</li>}
          </ul>
        )}
        <p className="note mt-2">
          Corner0-relative coordinates equal the Inspector values minus Corner0 only if the Corner0 object has no rotation and unit scale. InverseTransformPoint applies both.
        </p>

        <fieldset className="mt-4 rounded-[2px] border border-dashed border-illustrative/50 p-3">
          <legend className="px-1 text-[12px] font-semibold text-illustrative">Diagnostic alignment</legend>
          <label className="flex cursor-pointer items-center gap-2 text-[12px]">
            <input type="checkbox" checked={alignment.enabled} onChange={(ev) => setAlignment({ enabled: ev.target.checked })} className="accent-[var(--illustrative)]" />
            Show the path rotated and shifted (display only)
          </label>
          <p className="note mt-1.5">Rotates the recorded path about Corner0, then shifts it. Raw positions, raw deviation and the raw export columns never change; aligned values are labelled separately.</p>
          <div className="mt-2 grid grid-cols-3 gap-2">
            {(
              [
                ['yawDeg', 'Yaw °', 1],
                ['dx', 'Shift X m', 0.05],
                ['dz', 'Shift Z m', 0.05],
              ] as const
            ).map(([k, label, step]) => (
              <label key={k} className="text-[11px] text-ink-3">
                {label}
                <input
                  type="number"
                  inputMode="decimal"
                  step={step}
                  className="field mt-1 !px-2 !py-1 text-[12px] num"
                  value={alignment[k]}
                  disabled={!alignment.enabled}
                  onChange={(ev) => {
                    const v = Number(ev.target.value)
                    if (Number.isFinite(v)) setAlignment({ [k]: v })
                  }}
                />
              </label>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <button type="button" className="btn btn--quiet text-[12px]" disabled={!alignment.enabled} onClick={() => setAlignment({ yawDeg: 180 })}>
              Yaw 180°
            </button>
            <button type="button" className="btn btn--quiet text-[12px]" disabled={!alignment.enabled} onClick={() => setAlignment({ yawDeg: 90 })}>
              Yaw 90°
            </button>
            <button type="button" className="btn btn--quiet text-[12px]" onClick={resetAlignment}>
              Reset
            </button>
          </div>
        </fieldset>
      </details>
    </section>
  )
}

/** Top-down sketch of the raw recording against the track, in the scene's orientation (+X right, +Z up). */
function MiniMap({ session, corners, lapRange }: { session: Session; corners: Corners; lapRange: [number, number] }) {
  const W = 300
  const H = 170
  const data = useMemo(() => {
    const xs = [...corners.map((c) => c[0])]
    const zs = [...corners.map((c) => c[1])]
    const e = extentOf(session.position.x, session.position.y, session.position.z)
    xs.push(e.minX, e.maxX, 0)
    zs.push(e.minZ, e.maxZ, 0)
    const minX = Math.min(...xs) - 1, maxX = Math.max(...xs) + 1, minZ = Math.min(...zs) - 1, maxZ = Math.max(...zs) + 1
    // One scale for both axes keeps the physical aspect ratio.
    const k = Math.min(W / (maxX - minX), H / (maxZ - minZ))
    const ox = (W - (maxX - minX) * k) / 2, oz = (H - (maxZ - minZ) * k) / 2
    const px = (x: number) => ox + (x - minX) * k
    const pz = (z: number) => H - oz - (z - minZ) * k
    const step = Math.max(1, Math.floor(session.n / 1500))
    const path = (a: number, b: number) => {
      let d = ''
      for (let i = a; i < b; i += step) d += `${d ? 'L' : 'M'}${px(session.position.x[i]!).toFixed(1)},${pz(session.position.z[i]!).toFixed(1)}`
      return d
    }
    return { px, pz, all: path(0, session.n), lap: path(lapRange[0], lapRange[1]) }
  }, [session, corners, lapRange])
  const rect = corners.map(([x, z]) => `${data.px(x).toFixed(1)},${data.pz(z).toFixed(1)}`).join(' ')
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="mt-3 w-full rounded-[2px] bg-stage" role="img" aria-label="Top-down sketch of the raw recorded path against the track, Corner0 at the origin">
      <polygon points={rect} fill="none" stroke="var(--reference)" strokeWidth={1.5} />
      <path d={data.all} fill="none" stroke="var(--headset)" strokeOpacity={0.3} strokeWidth={1} />
      <path d={data.lap} fill="none" stroke="var(--headset)" strokeWidth={1.4} />
      <circle cx={data.px(0)} cy={data.pz(0)} r={3} fill="var(--text)" />
      <text x={data.px(0) + 5} y={data.pz(0) - 5} fontSize={9.5} fill="var(--text-3)">
        Corner0
      </text>
      <circle cx={data.px(TRACK.capsuleStart.x)} cy={data.pz(TRACK.capsuleStart.z)} r={2.5} fill="var(--target)" />
    </svg>
  )
}
