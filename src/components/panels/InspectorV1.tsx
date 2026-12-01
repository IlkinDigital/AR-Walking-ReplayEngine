import { useMemo, useState, type ReactNode } from 'react'
import { AlertTriangle, CircleX, Info } from 'lucide-react'
import { useLap } from '../../state/lapContext'
import { useStudio, type Facing } from '../../state/store'
import { playback } from '../../playback/controller'
import { finiteStats } from '../../data/numeric'
import { isAborted, LAP_STATUS_LABEL, type V1Lap, type V1Session } from '../../data/v1/session'
import { stepAt, stepChanges, stepIntervals } from '../../data/v1/overlay'
import { toEulerDeg } from '../../geometry/quat'
import type { QcMessage } from '../../data/types'
import { download, fmtBytes, fmtDuration, fmtLapTime, fmtNum } from '../../lib/format'
import { generateSyntheticV1 } from '../../demo/syntheticV1'

const seek = (t: number) => {
  playback.pause()
  playback.seek(t)
}

export function InspectorV1() {
  return (
    <aside className="panel scroll-thin min-h-0 overflow-y-auto" aria-label="Session details">
      <div className="panel-tab sticky top-0 z-10">
        <span className="panel-tab__title">Details</span>
        <span className="text-ink-3">labchase_replay_v1</span>
      </div>
      <SessionSection />
      <LapsSection />
      <LapDetailSection />
      <TrackSection />
      <CenterlineSection />
      <DisplaySection />
      <EventsSection />
      <QualitySection />
      <NotesSection />
    </aside>
  )
}

function SessionSection() {
  const s = useStudio((st) => st.v1)!
  const dur = s.t1 - s.t0
  return (
    <section className="section">
      <h2>Session</h2>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-medium text-ink-strong" title={s.sessionId}>
            {s.sessionId}
          </p>
          <p className="text-[11.5px] text-ink-3 num">
            {s.samples.n.toLocaleString()} samples · {s.events.length.toLocaleString()} events · {fmtDuration(dur)}
          </p>
        </div>
        {s.synthetic && <span className="flag flag--synthetic shrink-0">Synthetic</span>}
      </div>
      <table className="mt-3 w-full text-[12px]">
        <caption className="mb-1 text-left text-[11.5px] text-ink-3">Files (matched by header and session_id)</caption>
        <tbody>
          {s.files.map((f) => (
            <tr key={f.kind} className="border-t border-line-soft">
              <td className="py-1 font-mono text-[11px]">{f.fileName}</td>
              <td className="py-1 text-right num text-ink-2">{f.status === 'loaded' ? `${f.rows.toLocaleString()} rows` : ''}</td>
              <td className="py-1 pl-2 text-right">
                {f.status === 'loaded' ? <span className="tag tag--recorded">loaded</span> : f.status === 'missing' ? <span className="tag tag--na">missing</span> : <span className="tag text-danger" title={f.reason}>rejected</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="kv mt-3">
        <dt>Sampling</dt>
        <dd>
          {fmtNum(s.samples.stats.effectiveHz, 1)} Hz effective <span className="text-ink-3">· 50 Hz requested</span>
        </dd>
        <dt>Median interval</dt>
        <dd>{fmtNum(s.samples.stats.medianDtS * 1000, 1)} ms</dd>
        <dt>Longest gap</dt>
        <dd>{fmtNum(s.samples.stats.maxGapS, 3)} s</dd>
        <dt>Overlay source</dt>
        <dd>{s.overlay.source === 'events' ? 'events.csv (event-accurate)' : s.overlay.source === 'samples' ? 'sample snapshots only' : 'not recorded'}</dd>
        <dt>Size</dt>
        <dd>{fmtBytes(s.files.reduce((a, f) => a + f.byteSize, 0))}</dd>
      </dl>
      {s.synthetic && (
        <button
          type="button"
          className="btn btn--quiet mt-3 -ml-2 text-[12px]"
          onClick={() => {
            const g = generateSyntheticV1()
            download('samples.csv', g.samples, 'text/csv')
            download('events.csv', g.events, 'text/csv')
            download('corners.csv', g.corners, 'text/csv')
            download('centerline_colliders.csv', g.colliders, 'text/csv')
          }}
        >
          Download the synthetic session files
        </button>
      )}
    </section>
  )
}

/** Configurations in force while the overlay was enabled during a lap (event-derived timeline). */
function lapConfigs(s: V1Session, l: V1Lap): number[] {
  const set = new Set<number>()
  for (const [a, b] of stepIntervals(s.overlay.enabled, l.t0, l.t1, (v) => v === 1)) {
    set.add(stepAt(s.overlay.config, a))
    for (const c of stepChanges(s.overlay.config, a, b)) if (c.t < b) set.add(c.to)
  }
  set.delete(-1)
  return [...set]
}

function statusTag(st: V1Lap['status']) {
  if (st === 'completed') return <span className="tag tag--recorded">completed</span>
  if (isAborted(st)) return <span className="tag border-dashed text-danger">{LAP_STATUS_LABEL[st]}</span>
  if (st === 'pre-lap') return null
  return <span className="tag border-dashed text-warn">{LAP_STATUS_LABEL[st]}</span>
}

function LapsSection() {
  const s = useStudio((st) => st.v1)!
  const lapIndex = useStudio((st) => st.lapIndex)
  const setLap = useStudio((st) => st.setLap)
  const rows = useMemo(() => s.laps.map((l) => ({ l, configs: lapConfigs(s, l) })), [s])
  return (
    <section className="section">
      <h2>Laps</h2>
      <ol className="-mx-2 space-y-0.5" aria-label="Laps">
        {rows.map(({ l, configs }) => {
          const current = l.index === lapIndex
          const active = l.startedS !== null && l.endedS !== null ? l.endedS - l.startedS : null
          return (
            <li key={l.index}>
              <button
                type="button"
                onClick={() => setLap(l.index)}
                aria-current={current ? 'true' : undefined}
                className={`grid w-full grid-cols-[1fr_auto] gap-x-3 rounded-[2px] px-2 py-1.5 text-left transition-colors ${current ? 'bg-surface-3 ring-1 ring-line' : 'hover:bg-surface-2'}`}
              >
                <span className="flex items-center gap-2 font-medium">
                  <span className={`h-2 w-2 rounded-full ${current ? 'bg-headset' : 'bg-reference/60'}`} />
                  {l.label}
                  {statusTag(l.status)}
                </span>
                <span className="text-right text-ink-2 num" title={active !== null ? 'LAP_STARTED → LAP_ENDED' : 'Segment span'}>
                  {fmtLapTime(active ?? l.t1 - l.t0)}
                </span>
                <span className="col-span-2 flex items-center gap-1.5 pl-4 text-[11.5px] text-ink-3">
                  <span className="truncate">{configs.length === 0 ? (l.lapId === 0 ? 'before first lap' : 'no overlay enabled') : configs.length === 1 ? s.configs[configs[0]!]!.label : `${configs.length} configurations`}</span>
                  {configs.length > 1 && <span className="shrink-0 text-warn">· mixed</span>}
                  <span className="ml-auto shrink-0 num">{(l.stopIdx - l.startIdx + 1).toLocaleString()} samples</span>
                </span>
              </button>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

function LapDetailSection() {
  const { model } = useLap()
  const v = model.v1!
  const s = v.session
  const lap = v.lap
  const deviationStats = useMemo(() => ({ route: model.reference ? finiteStats(model.reference.dist) : null, centerline: v.centerlineDev ? finiteStats(v.centerlineDev) : null }), [model, v])
  const insideShare = useMemo(() => {
    if (!v.insideLane) return Number.NaN
    let n = 0, k = 0
    for (const x of v.insideLane) if (x >= 0) { n++; if (x === 1) k++ }
    return n ? k / n : Number.NaN
  }, [v])
  const lossS = v.trackingLoss.reduce((a, [p, q]) => a + q - p, 0)
  const span = model.n > 1 ? v.sessionT[model.n - 1]! - v.sessionT[0]! : Number.NaN
  const hz = span > 0 ? (model.n - 1) / span : Number.NaN
  const sides = v.geometry?.sides
  const utc = (i: number) => s.samples.utc[i] || '—'
  return (
    <section className="section">
      <h2>
        {lap.lapId === 0 ? 'Pre-lap (lap_id 0)' : `Lap ${lap.lapId}`} <span className="ml-1 font-normal">{statusTag(lap.status)}</span>
      </h2>
      <dl className="kv">
        <dt>Session ID</dt>
        <dd className="truncate font-mono text-[11px]" title={s.sessionId}>{s.sessionId}</dd>
        <dt>Lap ID</dt>
        <dd>{lap.lapId}{lap.part > 1 ? ` (part ${lap.part})` : ''}</dd>
        <dt>Started</dt>
        <dd>{lap.startedS !== null ? <button type="button" className="underline-offset-2 hover:underline" onClick={() => seek(lap.startedS! - v.t0)}>{lap.startedS.toFixed(3)} s</button> : <span className="text-ink-3">no LAP_STARTED</span>}</dd>
        <dt>Ended</dt>
        <dd>{lap.endedS !== null ? <button type="button" className="underline-offset-2 hover:underline" onClick={() => seek(lap.endedS! - v.t0)}>{lap.endedS.toFixed(3)} s · {lap.endValue}</button> : <span className="text-warn">no LAP_ENDED</span>}</dd>
        <dt>Lap duration</dt>
        <dd>{lap.startedS !== null && lap.endedS !== null ? fmtLapTime(lap.endedS - lap.startedS) : '—'} <span className="text-ink-3">· segment {fmtLapTime(model.duration)}</span></dd>
        <dt>UTC</dt>
        <dd className="truncate font-mono text-[10.5px]" title={`${utc(model.i0)} → ${utc(model.i0 + model.n - 1)}`}>{utc(model.i0).replace('T', ' ').replace(/\.\d+Z$/, 'Z')}</dd>
        <dt>Samples</dt>
        <dd>{model.n.toLocaleString()} <span className="text-ink-3">· {fmtNum(hz, 1)} Hz effective</span></dd>
        <dt>Tracking</dt>
        <dd className={v.trackingLoss.length ? 'text-danger' : ''}>{v.trackingLoss.length ? `lost ${v.trackingLoss.length}× (${fmtNum(lossS, 2)} s)` : 'no loss recorded'}</dd>
        <dt>Sample gaps</dt>
        <dd className={model.gaps.length ? 'text-warn' : ''}>{model.gaps.length ? `${model.gaps.length} (pose held, not interpolated)` : 'none'}</dd>
        <dt>Track size</dt>
        <dd>{sides ? `${fmtNum(sides[1]!, 3)} × ${fmtNum(sides[0]!, 3)} m` : '—'} <span className="text-ink-3">{v.geometryFrom === 'own' ? 'recorded' : v.geometryFrom === 'borrowed' ? `lap ${model.track?.borrowedFromLap}` : v.geometryFrom === 'nominal' ? 'nominal' : ''}</span></dd>
        <dt>Headset speed</dt>
        <dd>{fmtNum(model.speedStats.mean, 2)} / {fmtNum(model.speedStats.max, 2)} <span className="text-ink-3">m/s mean / max</span></dd>
      </dl>

      <div className="mt-3 rounded-[2px] border border-line-soft bg-surface-2 p-3">
        <p className="mb-2 text-[11.5px] text-ink-3">Recorded overlay configurations in this segment</p>
        {v.overlay.configSegments.length === 0 ? (
          <p className="text-[12.5px] text-ink-2">Overlay not enabled.</p>
        ) : (
          <table className="w-full text-[12px] num">
            <tbody>
              {v.overlay.configSegments.map((c, i) => (
                <tr key={i} className="border-t border-line-soft first:border-t-0">
                  <td className="py-1">
                    <button type="button" className="text-overlay underline-offset-2 hover:underline" onClick={() => seek(c.a)}>
                      {fmtLapTime(c.a)}
                    </button>
                    <span className="text-ink-3">–{fmtLapTime(c.b)}</span>
                  </td>
                  <td className="py-1 text-right">{c.config >= 0 ? v.configs[c.config]!.label : 'not recorded'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {v.overlay.configsInLap.length > 1 && (
          <p className="callout callout--warn mt-2 flex items-center gap-1.5">
            <AlertTriangle size={13} /> {v.overlay.configsInLap.length} different configurations in this lap; none is assigned to the whole lap.
          </p>
        )}
        <dl className="kv mt-2 text-[12px]">
          <dt>Enabled for</dt>
          <dd className="text-overlay">{fmtNum(model.overlay.activeS, 2)} s</dd>
          <dt>GameObject toggles</dt>
          <dd>{v.overlay.toggles.toLocaleString()}</dd>
        </dl>
      </div>

      <div className="mt-4 space-y-3">
        <StatBlock title="Horizontal deviation from walking centerline" tag="computed" stats={deviationStats.centerline} tone="text-centerline" empty={v.colliders ? 'Centerline could not be reconstructed.' : 'No centerline collider data.'} extra={Number.isFinite(insideShare) ? `${Math.round(insideShare * 100)}% of tracked samples inside the collider lane footprint` : undefined} />
        <StatBlock title="Distance to capsule waypoint route" tag="computed · not lane deviation" stats={deviationStats.route} tone="text-reference" empty="No track corners for this lap." />
      </div>
    </section>
  )
}

function StatBlock({ title, tag, stats, tone, empty, extra }: { title: string; tag: string; stats: ReturnType<typeof finiteStats> | null; tone: string; empty: string; extra?: string }) {
  return (
    <div>
      <p className="mb-1.5 flex items-center gap-2 text-[11.5px] text-ink-3">
        {title}
        <span className="tag tag--computed">{tag}</span>
      </p>
      {stats && stats.count ? (
        <dl className="grid grid-cols-4 gap-2 text-center">
          {(
            [
              ['Mean', stats.mean],
              ['RMS', stats.rms],
              ['P95', stats.p95],
              ['Max', stats.max],
            ] as const
          ).map(([k, val]) => (
            <div key={k} className="rounded-[2px] bg-surface-2 px-1 py-1.5">
              <dt className="text-[10.5px] text-ink-3">{k}</dt>
              <dd className={`m-0 text-[13.5px] font-semibold num ${tone}`}>{fmtNum(val, 2)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="note">{empty}</p>
      )}
      {extra && <p className="mt-1 text-[11px] text-ink-3">{extra}</p>}
    </div>
  )
}

function TrackSection() {
  const { model } = useLap()
  const v = model.v1!
  const nominal = useStudio((s) => s.nominalTrack)
  const setNominal = useStudio((s) => s.setNominalTrack)
  const g = v.geometry
  const pose = g?.corner0Pose
  const yaw = pose ? toEulerDeg(pose.rotation).yaw : Number.NaN
  return (
    <section className="section">
      <h2 className="flex items-center gap-2">
        Track geometry
        {v.geometryFrom === 'own' && <span className="tag tag--recorded">recorded at lap start</span>}
        {v.geometryFrom === 'borrowed' && <span className="tag tag--sim">borrowed: lap {model.track?.borrowedFromLap}</span>}
        {v.geometryFrom === 'nominal' && <span className="tag tag--sim">nominal · not recorded</span>}
        {v.geometryFrom === 'none' && <span className="tag tag--na">not recorded</span>}
      </h2>
      {g ? (
        <>
          <table className="w-full text-[12px] num">
            <caption className="mb-1 text-left text-[11.5px] text-ink-3">corner0_local_* (Corner0-relative, used as recorded)</caption>
            <tbody>
              {g.corners.map((c) => (
                <tr key={c.index} className="border-t border-line-soft">
                  <th scope="row" className="py-1 text-left font-medium">{c.name}</th>
                  <td className="py-1 text-right">x {fmtNum(c.local[0], 3)}</td>
                  <td className="py-1 text-right">y {fmtNum(c.local[1], 3)}</td>
                  <td className="py-1 text-right">z {fmtNum(c.local[2], 3)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="kv mt-2 text-[12px]">
            <dt>Edges</dt>
            <dd>{g.sides ? g.sides.map((x) => fmtNum(x, 3)).join(' · ') : '—'} m</dd>
            <dt>Squareness</dt>
            <dd className={g.maxAngleError > 3 ? 'text-warn' : ''}>{Number.isFinite(g.maxAngleError) ? `${fmtNum(g.maxAngleError, 2)}° max error` : '—'}</dd>
            <dt>Capsule start</dt>
            <dd>{g.capsuleStart ? g.capsuleStart.map((x) => fmtNum(x, 3)).join(', ') : 'not recorded'}</dd>
            <dt title="Signed area of the recorded capsule path, seen from above">Travel direction</dt>
            <dd>{v.direction ? `${v.direction} (from capsule path)` : 'unknown'}</dd>
            <dt>Corner0 in world</dt>
            <dd>{pose ? `${pose.position.map((x) => fmtNum(x, 2)).join(', ')} · yaw ${fmtNum(yaw, 1)}°` : '—'}</dd>
            <dt>Corner0 scale</dt>
            <dd className={pose && pose.scale.some((x) => Math.abs(x - 1) > 1e-3) ? 'text-warn' : ''}>{pose ? pose.scale.map((x) => fmtNum(x, 3)).join(', ') : '—'}</dd>
          </dl>
          {g.issues.map((i) => (
            <p key={i} className="callout callout--warn mt-2">{i}.</p>
          ))}
        </>
      ) : (
        <p className="note">No corners.csv snapshot is available{v.geometryFrom === 'nominal' ? '. The nominal LabChase layout (36.534 × 14.7 m) is drawn dashed and labelled; it is configuration, not a recording of this session.' : ', so the track is not drawn and route distance is unavailable. Hard-coded corners are never substituted silently.'}</p>
      )}
      {v.trackMove && (
        <p className="callout callout--warn mt-2">
          Corner0 moved during this lap from {fmtLapTime(v.trackMove.t - v.t0)} (up to {fmtNum(v.trackMove.maxShiftM, 3)} m, {fmtNum(v.trackMove.maxTurnDeg, 1)}°). The lap-start snapshot may not describe the track after that.
        </p>
      )}
      {(v.geometryFrom === 'none' || v.geometryFrom === 'nominal') && (
        <label className="mt-2 inline-flex cursor-pointer items-center gap-2 text-[12px] text-ink-2">
          <input type="checkbox" checked={nominal} onChange={(e) => setNominal(e.target.checked)} className="accent-[var(--reference)]" />
          Show the nominal LabChase layout (configured, not recorded)
        </label>
      )}
    </section>
  )
}

function CenterlineSection() {
  const { model } = useLap()
  const v = model.v1!
  const set = v.colliders
  const deviationRef = useStudio((s) => s.deviationRef)
  const setRef = useStudio((s) => s.setDeviationRef)
  const layers = useStudio((s) => s.layers)
  const setLayer = useStudio((s) => s.setLayer)
  const reasons = new Map(set?.skipped.map((k) => [k.record, k.reason]) ?? [])
  return (
    <section className="section">
      <h2 className="flex items-center gap-2">
        Walking centerline
        {set ? <span className={`tag ${set.reconstructable ? 'tag--recorded' : 'tag--sim'}`}>{set.reconstructable ? 'reconstructed' : 'partial'}</span> : <span className="tag tag--na">not recorded</span>}
      </h2>
      <p className="note">The capsule waypoint route (corners) and the walking centerline (colliders) are different paths. Choose which one the deviation indicator measures against.</p>
      <div className="seg mt-2 w-full" role="radiogroup" aria-label="Deviation reference">
        <button type="button" role="radio" aria-checked={deviationRef === 'centerline'} disabled={!v.centerline} onClick={() => setRef('centerline')} className="flex-1 disabled:opacity-40">
          Centerline
        </button>
        <button type="button" role="radio" aria-checked={deviationRef === 'route'} disabled={!model.track} onClick={() => setRef('route')} className="flex-1 disabled:opacity-40">
          Waypoint route
        </button>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        <Check label="Centerline" checked={layers.centerline} onChange={(x) => setLayer('centerline', x)} disabled={!v.centerline} />
        <Check label="Collider boxes" checked={layers.colliderBoxes} onChange={(x) => setLayer('colliderBoxes', x)} disabled={!set} />
        <Check label="Waypoint route" checked={layers.route} onChange={(x) => setLayer('route', x)} disabled={!model.track} />
      </div>
      {set && (
        <table className="mt-3 w-full text-[11.5px]">
          <caption className="mb-1 text-left text-[11.5px] text-ink-3">
            centerline_colliders.csv{v.collidersFrom === 'borrowed' ? ` (lap ${set.lapId}, borrowed)` : ''}
          </caption>
          <tbody>
            {set.records.map((r) => {
              const box = set.boxes.find((b) => b.segmentIndex === r.segmentIndex && b.name === r.name)
              const why = reasons.get(r)
              return (
                <tr key={`${r.segmentIndex}-${r.name}`} className="border-t border-line-soft align-top">
                  <td className="py-1 pr-1 num text-ink-3">{r.segmentIndex}</td>
                  <td className="py-1">
                    <span className="font-medium">{r.name || '—'}</span> <span className="text-ink-3">{r.type}</span>
                    {r.enabled === 0 && <span className="ml-1 tag tag--na">disabled</span>}
                    {why && <span className="block text-[11px] text-warn">{why}</span>}
                  </td>
                  <td className="py-1 text-right num">{box ? `${fmtNum(Math.hypot(box.b[0] - box.a[0], box.b[2] - box.a[2]), 2)} × ${fmtNum(box.width, 2)} m` : '—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      {set?.notes.map((n) => (
        <p key={n} className="note mt-1">{n}.</p>
      ))}
      <p className="note mt-2">Centerline = long horizontal axis of each enabled BoxCollider, from position_corner0, rotation_corner0, world_lossy_scale (÷ Corner0 scale), box_center and box_size. Non-box colliders are not reconstructed.</p>
    </section>
  )
}

function Check({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className={`inline-flex items-center gap-1.5 text-[12px] ${disabled ? 'opacity-40' : 'cursor-pointer text-ink-2'}`}>
      <input type="checkbox" checked={checked && !disabled} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="accent-[var(--headset)]" />
      {label}
    </label>
  )
}

function DisplaySection() {
  const pathColor = useStudio((s) => s.pathColor)
  const setPathColor = useStudio((s) => s.setPathColor)
  const facing = useStudio((s) => s.facing)
  const setFacing = useStudio((s) => s.setFacing)
  const showBody = useStudio((s) => s.showBody)
  const setShowBody = useStudio((s) => s.setShowBody)
  const layers = useStudio((s) => s.layers)
  const setLayer = useStudio((s) => s.setLayer)
  const { model } = useLap()
  const hasQuat = model.quaternion !== null
  const facings: { id: Facing; label: string; disabled: boolean }[] = [
    { id: 'recorded', label: 'Recorded', disabled: !hasQuat },
    { id: 'travel', label: 'Travel dir.', disabled: false },
    { id: 'neutral', label: 'Not shown', disabled: false },
  ]
  return (
    <section className="section">
      <h2>Display</h2>
      <Row label="Head rotation">
        <div className="seg" role="radiogroup" aria-label="Head rotation">
          {facings.map((f) => (
            <button key={f.id} type="button" role="radio" aria-checked={facing === f.id} disabled={f.disabled} onClick={() => setFacing(f.id)} className="disabled:opacity-40">
              {f.label}
            </button>
          ))}
        </div>
      </Row>
      <Row label="Path colour">
        <div className="seg" role="radiogroup" aria-label="Path colour">
          <button type="button" role="radio" aria-checked={pathColor === 'uniform'} onClick={() => setPathColor('uniform')}>
            Uniform
          </button>
          <button type="button" role="radio" aria-checked={pathColor === 'deviation'} onClick={() => setPathColor('deviation')}>
            Deviation
          </button>
        </div>
      </Row>
      <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
        <Check label="Head-forward ray" checked={layers.headRay} onChange={(x) => setLayer('headRay', x)} disabled={!hasQuat} />
        <Check label="Capsule trajectory" checked={layers.capsulePath} onChange={(x) => setLayer('capsulePath', x)} disabled={!model.v1?.capsule} />
        <Check label="Target-face point" checked={layers.targetFace} onChange={(x) => setLayer('targetFace', x)} />
        <Check label="Body (illustrative)" checked={showBody} onChange={setShowBody} />
        <Check label="Gait (illustrative)" checked={layers.gait} onChange={(x) => setLayer('gait', x)} disabled={!showBody} />
      </div>
      <p className="note mt-2">
        The head pose is the recorded headset pose. The ray is head-forward, not eye gaze. The Quest records no body tracking: body, leg and arm motion are illustrative only (gait phase follows distance walked).
      </p>
    </section>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-3">
      <span className="text-[12px] text-ink-2">{label}</span>
      {children}
    </div>
  )
}

function EventsSection() {
  const { model } = useLap()
  const v = model.v1!
  const [showToggles, setShowToggles] = useState(false)
  const list = v.events.filter((e) => showToggles || e.e.type !== 'OVERLAY_VISIBILITY_TOGGLE')
  const toggles = v.events.length - v.events.filter((e) => e.e.type !== 'OVERLAY_VISIBILITY_TOGGLE').length
  return (
    <section className="section">
      <details>
        <summary className="section-head cursor-pointer">
          Events in this segment <span className="font-normal text-ink-3">({v.events.length})</span>
        </summary>
        {toggles > 0 && (
          <label className="mt-2 inline-flex cursor-pointer items-center gap-2 text-[12px] text-ink-2">
            <input type="checkbox" checked={showToggles} onChange={(e) => setShowToggles(e.target.checked)} />
            Include {toggles} visibility toggles
          </label>
        )}
        <ol className="scroll-thin mt-2 max-h-[280px] space-y-0.5 overflow-y-auto text-[11.5px]">
          {list.map(({ e, lapT }) => (
            <li key={e.i}>
              <button type="button" className="grid w-full grid-cols-[64px_1fr] gap-2 rounded-[2px] px-1 py-0.5 text-left hover:bg-surface-2" onClick={() => seek(Math.max(0, lapT))}>
                <span className="num text-ink-3">{fmtLapTime(lapT)}</span>
                <span className="min-w-0 truncate" title={`${e.type} ${e.value} ${e.details}`}>
                  <span className={e.type.startsWith('OVERLAY') || e.type === 'FLASHING_STOPPED' ? 'text-overlay' : e.type === 'LAP_ENDED' && e.value !== 'completed' ? 'text-danger' : ''}>{e.type}</span>
                  {e.value && <span className="text-ink-3"> · {e.value}</span>}
                </span>
              </button>
            </li>
          ))}
        </ol>
      </details>
    </section>
  )
}

function QualitySection() {
  const s = useStudio((st) => st.v1)!
  const { model } = useLap()
  // Import notes are already part of the session messages (sessionFromPlan).
  const all: QcMessage[] = [...model.v1!.warnings, ...s.messages]
  const order = { error: 0, warn: 1, info: 2 }
  all.sort((a, b) => order[a.level] - order[b.level])
  return (
    <section className="section">
      <h2 className="flex items-center gap-2">
        Validation
        <span className="tag">{all.filter((w) => w.level === 'error').length} errors</span>
        <span className="tag">{all.filter((w) => w.level === 'warn').length} warnings</span>
      </h2>
      {all.length === 0 ? (
        <p className="note">No validation issues found.</p>
      ) : (
        <ul className="space-y-1.5">
          {all.map((w, i) => (
            <li key={i} className="flex gap-2 text-[12px] leading-snug">
              {w.level === 'info' ? <Info size={13} className="mt-[2px] shrink-0 text-ink-3" /> : w.level === 'error' ? <CircleX size={13} className="mt-[2px] shrink-0 text-danger" /> : <AlertTriangle size={13} className="mt-[2px] shrink-0 text-warn" />}
              <span className={w.level === 'info' ? 'text-ink-2' : ''}>
                {w.text}
                {w.line ? <span className="font-mono text-[11px] text-ink-3"> line {w.line}</span> : null}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function NotesSection() {
  return (
    <section className="section">
      <details>
        <summary className="section-head cursor-pointer">How to read these fields</summary>
        <ul className="note mt-2 list-disc space-y-1.5 pl-4">
          <li>The replay clock is elapsed_s, shared by all four files. Real timestamps are used; nothing assumes 50 Hz.</li>
          <li>Positions and rotations are Corner0-relative (head_corner0_*, capsule_corner0_*, corner0_local_*) and are used as recorded; Corner0 is never subtracted again.</li>
          <li>Unity is left-handed. The 3D view reflects Z: positions (x, y, −z) and quaternions (−x, −y, z, w), in one place for everything.</li>
          <li>Overlay enabled = manager state (SHOW/HIDE). GameObject active = the selected overlay object (visibility toggles). Flashing = coroutine running. These are Unity state changes, not measured photon onset.</li>
          <li>A requested FOV does not prove the optical angular coverage. Tall is shown as Vertical and Wide as Horizontal; raw values are kept.</li>
          <li>PHOTON_COMMAND events may carry pending settings; they never set the overlay state.</li>
          <li>target_relative_yaw/pitch are angles to the target relative to headset-forward (pitch + = below), not head orientation.</li>
          <li>Route distance is to the capsule's waypoint rectangle. Centerline deviation is to the reconstructed collider centerline. They are different measures.</li>
        </ul>
      </details>
    </section>
  )
}
