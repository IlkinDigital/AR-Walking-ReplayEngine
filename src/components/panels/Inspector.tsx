import { useMemo, useRef, type ReactNode } from 'react'
import { AlertTriangle, FileUp, Info, RotateCcw, Save, Trash2 } from 'lucide-react'
import { useLap } from '../../state/lapContext'
import { selectRecordedTarget, useStudio, type CapsuleMode, type Facing } from '../../state/store'
import { playback } from '../../playback/controller'
import { cornerFrameWarnings, describeTrack, trackToJson, travelLoop } from '../../geometry/track'
import { TRACK } from '../../geometry/coordinates'
import { DiagnosticsSection } from './Diagnostics'
import { summarizeLapOverlay } from '../../data/overlays'
import { lapTime } from '../../data/laps'
import type { OverlayConfig, QcMessage } from '../../data/types'
import { download, fmtBytes, fmtDuration, fmtLapTime, fmtNum } from '../../lib/format'
import { generateSyntheticSession } from '../../demo/synthetic'

export function Inspector() {
  return (
    <aside className="panel scroll-thin min-h-0 overflow-y-auto" aria-label="Session details">
      <div className="panel-tab sticky top-0 z-10">
        <span className="panel-tab__title">Details</span>
      </div>
      <SessionSection />
      <LapsSection />
      <LapDetailSection />
      <TrackSection />
      <DiagnosticsSection />
      <CapsuleSection />
      <DisplaySection />
      <QualitySection />
      <NotesSection />
    </aside>
  )
}

function SessionSection() {
  const s = useStudio((st) => st.session)!
  const laps = useStudio((st) => st.laps)
  const recorded = Object.keys(s.columns)
  return (
    <section className="section">
      <h2>Recording</h2>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-medium text-ink-strong" title={s.source.fileName}>
            {s.source.fileName}
          </p>
          <p className="text-[11.5px] text-ink-3 num">
            {fmtBytes(s.source.byteSize)} · {s.n.toLocaleString()} samples · {fmtDuration(s.elapsedS[s.n - 1]!)}
          </p>
        </div>
        {s.source.synthetic && <span className="flag flag--synthetic shrink-0">Synthetic</span>}
      </div>
      <dl className="kv mt-3">
        <dt>Laps</dt>
        <dd>
          {laps.filter((l) => l.complete).length} complete
          {laps.some((l) => !l.complete) ? `, ${laps.filter((l) => !l.complete).length} incomplete` : ''}
        </dd>
        <dt>Sample rate</dt>
        <dd>{Number.isFinite(s.stats.medianDtS) ? `${(1 / s.stats.medianDtS).toFixed(1)} Hz median` : '—'}</dd>
        <dt>Longest gap</dt>
        <dd>{fmtNum(s.stats.maxGapS, 2)} s</dd>
      </dl>
      <p className="mt-3 text-[11px] text-ink-3">Columns read</p>
      <div className="mt-1 flex flex-wrap gap-1">
        {recorded.map((c) => (
          <span key={c} className="tag">
            {c}
          </span>
        ))}
        {s.quaternion && <span className="tag tag--recorded">{s.quaternion.columns[0].replace(/\.?x$/i, '')} quaternion</span>}
        {s.inlineTarget && <span className="tag tag--recorded">{s.inlineTarget.prefix}.x/y/z</span>}
      </div>
      {s.source.synthetic && (
        <button
          type="button"
          className="btn btn--quiet mt-3 -ml-2 text-[12px]"
          onClick={() => {
            const d = generateSyntheticSession()
            download(d.questFileName, d.questCsv, 'text/csv')
            download(d.targetFileName, d.targetCsv, 'text/csv')
          }}
        >
          Download the synthetic CSV files
        </button>
      )}
    </section>
  )
}

function LapsSection() {
  const s = useStudio((st) => st.session)!
  const laps = useStudio((st) => st.laps)
  const lapIndex = useStudio((st) => st.lapIndex)
  const setLap = useStudio((st) => st.setLap)
  const rows = useMemo(
    () =>
      laps.map((lap) => {
        const t = lapTime(s.elapsedS, lap)
        const ov = summarizeLapOverlay(s.overlay, lap, t)
        return { lap, duration: t[t.length - 1] ?? 0, n: lap.stopIdx - lap.startIdx + 1, ov }
      }),
    [s, laps],
  )
  return (
    <section className="section">
      <h2>Laps</h2>
      <ol className="-mx-2 space-y-0.5" aria-label="Laps">
        {rows.map(({ lap, duration, n, ov }) => {
          const current = lap.index === lapIndex
          return (
            <li key={lap.index}>
              <button
                type="button"
                onClick={() => setLap(lap.index)}
                aria-current={current ? 'true' : undefined}
                className={`grid w-full grid-cols-[1fr_auto] gap-x-3 rounded-[2px] px-2 py-1.5 text-left transition-colors ${current ? 'bg-surface-3 ring-1 ring-line' : 'hover:bg-surface-2'}`}
              >
                <span className="flex items-center gap-2 font-medium">
                  <span className={`h-2 w-2 rounded-full ${current ? 'bg-headset' : 'bg-reference/60'}`} />
                  {lap.label.replace(' (missing Stop)', '')}
                  {!lap.complete && <span className="tag !h-[18px] border-dashed text-warn">incomplete</span>}
                </span>
                <span className="text-right text-ink-2 num">{fmtLapTime(duration)}</span>
                <span className="col-span-2 flex items-center gap-1.5 pl-4 text-[11.5px] text-ink-3">
                  <span className="truncate">{ov.known ? ov.configuration : 'Overlay configuration unknown'}</span>
                  {ov.multiple && (
                    <span className="shrink-0 text-warn" title="More than one configuration logged in this lap">
                      · mixed
                    </span>
                  )}
                  <span className="ml-auto shrink-0 num">{n.toLocaleString()} samples</span>
                </span>
              </button>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

function ConfigGrid({ c }: { c: OverlayConfig }) {
  const constrained = c.orientation === 'Horizontal' ? 'vertical extent constrained; width beyond peripheral view' : c.orientation === 'Vertical' ? 'horizontal extent constrained; height beyond peripheral view' : 'both extents constrained'
  return (
    <dl className="kv">
      <dt>Nominal angle</dt>
      <dd>{c.fov}°</dd>
      <dt>Orientation</dt>
      <dd title={constrained}>{c.orientation}</dd>
      <dt>Eyes</dt>
      <dd>{c.eyes}</dd>
      <dt>Screen</dt>
      <dd>{c.screen === 'UNSPECIFIED' ? <span className="text-ink-3">not in marker</span> : c.screen === 'BSOD' ? 'BSOD' : 'White'}</dd>
    </dl>
  )
}

function LapDetailSection() {
  const { model } = useLap()
  const session = useStudio((s) => s.session)!
  const track = useStudio((s) => s.track)
  const ov = model.overlay
  const activeConfigs = useMemo(() => {
    const set = new Set<number>()
    for (let i = 0; i < model.n; i++) if (model.state[i] === 1 && model.configIndex[i]! >= 0) set.add(model.configIndex[i]!)
    return set
  }, [model])

  return (
    <section className="section">
      <h2>
        {model.lap.label}
        <span className="ml-2 font-normal text-ink-3">{model.lap.complete ? 'complete' : model.lap.endReason === 'repeated-start' ? 'closed by a repeated Start' : model.lap.endReason === 'end-of-file' ? 'no Stop before file end' : 'no lap markers'}</span>
      </h2>
      <dl className="kv">
        <dt>Duration</dt>
        <dd>{fmtLapTime(model.duration)}</dd>
        <dt>Samples</dt>
        <dd>
          {model.n.toLocaleString()}
          {Number.isFinite(model.sampleRateHz) ? <span className="text-ink-3"> · {model.sampleRateHz.toFixed(1)} Hz</span> : null}
        </dd>
        <dt>CSV lines</dt>
        <dd className="font-mono text-[11.5px]">
          {model.line[0]}–{model.line[model.n - 1]}
        </dd>
        <dt>Overlay active</dt>
        <dd className="text-overlay">
          {fmtNum(ov.activeS, 2)} s <span className="text-ink-3">({model.duration ? Math.round((ov.activeS / model.duration) * 100) : 0}%)</span>
        </dd>
        <dt title="Horizontal headset speed derived from recorded positions">Speed, mean / max</dt>
        <dd>
          {fmtNum(model.speedStats.mean, 2)} / {fmtNum(model.speedStats.max, 2)} <span className="text-ink-3">m/s</span>
        </dd>
        <dt>Overlay events in lap</dt>
        <dd>
          {ov.events}
          {ov.undecodedEvents ? <span className="text-danger"> + {ov.undecodedEvents} undecodable</span> : null}
        </dd>
      </dl>

      <div className="mt-3 rounded-[2px] border border-line-soft bg-surface-2 p-3">
        <p className="mb-2 text-[11.5px] text-ink-3">{ov.multiple ? 'Most-active overlay configuration' : 'Overlay configuration'}</p>
        {ov.config ? <ConfigGrid c={ov.config} /> : <p className="text-[12.5px] text-ink-2">Unknown — no decodable overlay marker before or during this lap.</p>}
      </div>

      {ov.multiple && (
        <div className="callout callout--warn mt-2">
          <p className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle size={13} /> More than one configuration in this lap
          </p>
          <ul className="mt-1 space-y-0.5">
            {ov.configHistory.map((label) => {
              const idx = session.overlay.configs.findIndex((c) => c.label === label)
              return (
                <li key={label} className="flex justify-between gap-2">
                  <span>{label}</span>
                  <span className="text-ink-3">{activeConfigs.has(idx) ? 'active in lap' : 'off state only'}</span>
                </li>
              )
            })}
          </ul>
        </div>
      )}
      {ov.carriedIn && (
        <p className="note mt-2">
          State at lap start ({ov.carriedIn.state ? 'on' : 'off'}) was carried in from <span className="font-mono text-[11px]">{ov.carriedIn.event.raw}</span> at CSV line {ov.carriedIn.event.line}.
        </p>
      )}

      {ov.intervals.length > 0 && (
        <table className="mt-3 w-full text-[12px] num">
          <caption className="mb-1 text-left text-[11.5px] text-ink-3">Overlay-active intervals (lap time)</caption>
          <thead>
            <tr className="text-ink-3">
              <th className="py-1 text-left font-normal">On</th>
              <th className="py-1 text-left font-normal">Off</th>
              <th className="py-1 text-right font-normal">Duration</th>
            </tr>
          </thead>
          <tbody>
            {ov.intervals.map(([a, b], i) => (
              <tr key={i} className="border-t border-line-soft">
                <td className="py-1">
                  <button type="button" className="text-overlay underline-offset-2 hover:underline" onClick={() => { playback.pause(); playback.seek(a) }}>
                    {fmtLapTime(a)}
                  </button>
                </td>
                <td className="py-1">
                  <button type="button" className="underline-offset-2 hover:underline" onClick={() => { playback.pause(); playback.seek(b) }}>
                    {b >= model.duration - 1e-9 && model.state[model.n - 1] === 1 ? `${fmtLapTime(b)} (lap end)` : fmtLapTime(b)}
                  </button>
                </td>
                <td className="py-1 text-right">{(b - a).toFixed(2)} s</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div className="mt-4">
        <p className="mb-1.5 flex items-center gap-2 text-[11.5px] text-ink-3">
          Horizontal deviation, raw positions
          <span className="tag tag--computed">{track.source === 'custom' ? 'custom track' : 'measurement'}</span>
        </p>
        {model.refStats && <StatGrid stats={model.refStats} tone="text-deviation" />}
        {model.alignedStats && (
          <>
            <p className="mb-1.5 mt-3 flex items-center gap-2 text-[11.5px] text-illustrative">
              After diagnostic alignment
              <span className="tag tag--sim">not a measurement</span>
            </p>
            <StatGrid stats={model.alignedStats} tone="text-illustrative" />
          </>
        )}
        <p className="mt-1.5 text-[11px] text-ink-3">Metres in the X/Z plane, unsigned, per sample, against the {track.source === 'custom' ? 'custom' : 'LabChase'} route.</p>
      </div>
    </section>
  )
}

function StatGrid({ stats, tone }: { stats: { mean: number; rms: number; p95: number; max: number }; tone: string }) {
  return (
    <dl className="grid grid-cols-4 gap-2 text-center">
      {(
        [
          ['Mean', stats.mean],
          ['RMS', stats.rms],
          ['P95', stats.p95],
          ['Max', stats.max],
        ] as const
      ).map(([k, v]) => (
        <div key={k} className="rounded-[2px] bg-surface-2 px-1 py-1.5">
          <dt className="text-[10.5px] text-ink-3">{k}</dt>
          <dd className={`m-0 text-[13.5px] font-semibold num ${tone}`}>{fmtNum(v, 2)}</dd>
        </div>
      ))}
    </dl>
  )
}

function TrackSection() {
  const track = useStudio((s) => s.track)
  const text = useStudio((s) => s.trackText)
  const error = useStudio((s) => s.trackError)
  const setText = useStudio((s) => s.setTrackText)
  const apply = useStudio((s) => s.applyTrackText)
  const loadJson = useStudio((s) => s.loadTrackJson)
  const reset = useStudio((s) => s.resetTrack)
  const file = useRef<HTMLInputElement>(null)
  const facts = describeTrack(track.corners)
  const frameWarnings = track.source === 'custom' ? cornerFrameWarnings(track.corners) : []

  return (
    <section className="section">
      <h2 className="flex items-center gap-2">
        Reference track
        <span className={`tag ${track.source === 'custom' ? 'tag--sim' : 'tag--recorded'}`}>{track.source === 'custom' ? 'custom for this session' : 'LabChase configuration'}</span>
      </h2>
      <table className="w-full text-[12px] num">
        <caption className="mb-1 text-left text-[11.5px] text-ink-3">Corner0-relative metres, as listed (the capsule visits them in reverse)</caption>
        <tbody>
          {track.corners.map(([x, z], i) => (
            <tr key={i} className="border-t border-line-soft">
              <th scope="row" className="py-1 text-left font-medium">Corner{i}</th>
              <td className="py-1 text-right">x {fmtNum(x, 3)}</td>
              <td className="py-1 text-right">z {fmtNum(z, 3)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="kv mt-2 text-[12px]">
        <dt>Size (X × Z)</dt>
        <dd>
          {fmtNum(facts.sides[3]!, 3)} × {fmtNum(facts.sides[0]!, 3)} m
        </dd>
        <dt>Capsule start</dt>
        <dd>
          x {TRACK.capsuleStart.x}, z {TRACK.capsuleStart.z} m
        </dd>
        <dt>Travel direction</dt>
        <dd title="Seen from above with +X right and +Z up">
          Counter-clockwise · {travelLoop(track.corners).map((p) => `C${p.index}`).join(' → ')} → C0
        </dd>
        {facts.maxAngleError > 0.05 && (
          <>
            <dt>Largest corner error</dt>
            <dd className={facts.maxAngleError > 3 ? 'text-warn' : ''}>{fmtNum(facts.maxAngleError, 1)}° from square</dd>
          </>
        )}
      </dl>
      {frameWarnings.map((w) => (
        <p key={w} className="callout callout--warn mt-2">
          {w}
        </p>
      ))}

      <details className="mt-3" open={track.source === 'custom' || Boolean(error)}>
        <summary className="cursor-pointer text-[12px] text-ink-2">Use different corners for this session</summary>
        <label htmlFor="track-corners" className="note mt-2 block">
          Only if this session used a different layout. Four <span className="font-mono text-[11px]">x,z</span> pairs in waypoint order, Corner0-relative metres (Corner0 = 0,0). Not Unity world coordinates.
        </label>
        <textarea
          id="track-corners"
          className="field mt-2 font-mono text-[12px]"
          rows={4}
          spellCheck={false}
          autoComplete="off"
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? 'track-error' : undefined}
        />
        {error && (
          <p id="track-error" className="mt-1.5 text-[12px] text-danger" role="alert">
            {error}
          </p>
        )}
        <div className="mt-2 flex flex-wrap gap-1.5">
          <button type="button" className="btn" onClick={apply} disabled={!text.trim()}>
            Apply corners
          </button>
          <button type="button" className="btn btn--quiet text-[12px]" onClick={() => file.current?.click()}>
            <FileUp size={14} /> Import JSON
          </button>
          <button type="button" className="btn btn--quiet text-[12px]" onClick={() => download(track.source === 'custom' ? 'track_custom.json' : 'track_labchase.json', trackToJson(track), 'application/json')}>
            <Save size={14} /> Save JSON
          </button>
          {track.source === 'custom' && (
            <button type="button" className="btn btn--quiet text-[12px]" onClick={reset}>
              <RotateCcw size={14} /> Back to LabChase track
            </button>
          )}
          <input
            ref={file}
            type="file"
            accept=".json,application/json"
            className="sr-only"
            tabIndex={-1}
            onChange={async (e) => {
              const f = e.target.files?.[0]
              if (f) loadJson(await f.text())
              e.target.value = ''
            }}
          />
        </div>
      </details>
    </section>
  )
}

function CapsuleSection() {
  const mode = useStudio((s) => s.capsuleMode)
  const setMode = useStudio((s) => s.setCapsuleMode)
  const recorded = useStudio(selectRecordedTarget)
  const targetError = useStudio((s) => s.targetError)
  const loadTarget = useStudio((s) => s.loadTargetCsv)
  const clearTarget = useStudio((s) => s.clearTargetFile)
  const targetFile = useStudio((s) => s.targetFile)
  const { model } = useLap()
  const file = useRef<HTMLInputElement>(null)

  const options: { id: CapsuleMode; label: string; disabled: boolean; hint: string }[] = [
    { id: 'off', label: 'Hidden', disabled: false, hint: 'Capsule position is not shown.' },
    { id: 'recorded', label: 'Recorded', disabled: !recorded, hint: recorded ? recorded.label : 'Import a Time,Target.x,Target.y,Target.z file.' },
    { id: 'simulated', label: 'Simulated', disabled: !model.simulated, hint: model.simulated ? 'Constant-speed drawing around the track.' : model.simulatedError ?? 'Needs a reference track.' },
  ]
  return (
    <section className="section">
      <h2>Capsule</h2>
      <div className="seg w-full" role="radiogroup" aria-label="Capsule display">
        {options.map((o) => (
          <button key={o.id} type="button" role="radio" aria-checked={mode === o.id} disabled={o.disabled} onClick={() => setMode(o.id)} title={o.hint} className="flex-1 disabled:cursor-not-allowed disabled:opacity-40">
            {o.label}
          </button>
        ))}
      </div>
      {mode === 'simulated' && (
        <p className="callout callout--warn mt-2">
          The dashed capsule moves counter-clockwise at constant speed from the known start, 2.4384 m along +X from Corner0. LabChase changes speed at random, so this only illustrates a possible position. It is excluded from every metric.
        </p>
      )}
      {mode !== 'simulated' && !recorded && (
        <p className="note mt-2">This Quest CSV logs headset–capsule Distance but no capsule coordinates, so the capsule cannot be placed. Distance is charted as recorded.</p>
      )}
      {recorded && mode === 'recorded' && model.target && (
        <p className="note mt-2">
          {model.target.covered === model.n ? 'Covers every sample in this lap.' : `Covers ${model.target.covered} of ${model.n} samples in this lap; it is hidden outside that range (no extrapolation).`}
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-1.5">
        <button type="button" className="btn" onClick={() => file.current?.click()}>
          <FileUp size={14} /> Import capsule CSV
        </button>
        {targetFile && (
          <button type="button" className="btn btn--quiet text-[12px]" onClick={clearTarget}>
            <Trash2 size={14} /> Remove
          </button>
        )}
        <input
          ref={file}
          type="file"
          accept=".csv,text/csv"
          className="sr-only"
          tabIndex={-1}
          onChange={async (e) => {
            const f = e.target.files?.[0]
            if (f) loadTarget(await f.text(), f.name)
            e.target.value = ''
          }}
        />
      </div>
      {targetError && (
        <p className="mt-1.5 text-[12px] text-danger" role="alert">
          {targetError}
        </p>
      )}
    </section>
  )
}

function DisplaySection() {
  const pathColor = useStudio((s) => s.pathColor)
  const setPathColor = useStudio((s) => s.setPathColor)
  const facing = useStudio((s) => s.facing)
  const setFacing = useStudio((s) => s.setFacing)
  const showBody = useStudio((s) => s.showBody)
  const setShowBody = useStudio((s) => s.setShowBody)
  const hasQuat = useStudio((s) => Boolean(s.session?.quaternion))
  const track = useStudio((s) => s.track)
  const { model } = useLap()
  const facings: { id: Facing; label: string; disabled: boolean }[] = [
    { id: 'neutral', label: 'Not shown', disabled: false },
    { id: 'travel', label: 'Travel dir.', disabled: false },
    { id: 'recorded', label: 'Recorded', disabled: !hasQuat },
  ]
  return (
    <section className="section">
      <h2>Display</h2>
      <Row label="Path colour">
        <div className="seg" role="radiogroup" aria-label="Path colour">
          <button type="button" role="radio" aria-checked={pathColor === 'uniform'} onClick={() => setPathColor('uniform')}>
            Uniform
          </button>
          <button type="button" role="radio" aria-checked={pathColor === 'deviation'} disabled={!track} onClick={() => setPathColor('deviation')} className="disabled:opacity-40">
            Deviation
          </button>
        </div>
      </Row>
      {pathColor === 'deviation' && track && model.refStats && (
        <div className="mb-3 mt-[-4px] flex items-center gap-2 text-[11px] text-ink-3 num">
          <span>0</span>
          <span className="h-1.5 flex-1 rounded" style={{ background: 'linear-gradient(90deg, var(--headset), var(--text), var(--deviation))' }} />
          <span>≥ {fmtNum(Math.max(0.25, (model.alignedStats ?? model.refStats).p95 * 1.15), 2)} m</span>
        </div>
      )}
      <Row label="Facing">
        <div className="seg" role="radiogroup" aria-label="Avatar facing">
          {facings.map((f) => (
            <button key={f.id} type="button" role="radio" aria-checked={facing === f.id} disabled={f.disabled} onClick={() => setFacing(f.id)} className="disabled:opacity-40">
              {f.label}
            </button>
          ))}
        </div>
      </Row>
      {facing === 'travel' && <p className="callout mb-3 mt-[-4px]">Illustrative: the body turns toward the direction of recent horizontal movement. This is not where the participant was looking.</p>}
      <Row label="Body and feet">
        <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] text-ink-2">
          <input type="checkbox" checked={showBody} onChange={(e) => setShowBody(e.target.checked)} className="accent-[var(--headset)]" />
          Show (illustrative)
        </label>
      </Row>
      <p className="note">
        Body height {model.bodyHeightFrom === 'median-head-height' ? `follows the lap's median head height (${fmtNum(model.bodyEyeHeight, 2)} m)` : `is nominal (1.6 m), because the recorded head heights do not look like a standing eye height above the Corner0 plane (y = 0); the head stays at its recorded Y`}. Pose is static; no gait is reconstructed.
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

function QualitySection() {
  const session = useStudio((s) => s.session)!
  const lapWarnings = useStudio((s) => s.lapWarnings)
  const target = useStudio(selectRecordedTarget)
  const { model } = useLap()
  const all: QcMessage[] = [...session.warnings, ...lapWarnings, ...(target?.warnings ?? [])]
  if (model.legacyMasked) all.push({ level: 'info', code: 'legacy.masked', text: `${model.legacyMasked} negative legacy Deviation values in this lap were treated as missing.` })
  const order = { error: 0, warn: 1, info: 2 }
  all.sort((a, b) => order[a.level] - order[b.level])
  return (
    <section className="section">
      <h2 className="flex items-center gap-2">
        Data quality
        <span className="tag">{all.filter((w) => w.level !== 'info').length} warnings</span>
      </h2>
      {all.length === 0 ? (
        <p className="note">No parsing or timing issues found.</p>
      ) : (
        <ul className="space-y-1.5">
          {all.map((w, i) => (
            <li key={i} className="flex gap-2 text-[12px] leading-snug">
              {w.level === 'info' ? <Info size={13} className="mt-[2px] shrink-0 text-ink-3" /> : <AlertTriangle size={13} className="mt-[2px] shrink-0 text-warn" />}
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
          <li>Position.x/y/z is the headset camera from Points[0].InverseTransformPoint, i.e. already relative to Corner0. It is not the body centre or the feet.</li>
          <li>Start/Stop is the capsule's lap state. The overlay is read only from Flashing.</li>
          <li>Flashing logs overlay-manager state changes. Shaded intervals show when the manager was on, not individual flashes.</li>
          <li>Distance is a single 3D headset–capsule distance; it cannot locate the capsule.</li>
          <li>The legacy Deviation field is a 3D distance to a centreline collider. Path deviation here is recomputed in the XZ plane from the four corners.</li>
          <li>Pitch and Yaw appear swapped and are target-relative, so they never rotate the avatar's head.</li>
          <li>Coordinates are Corner0-relative metres: Corner0 is the origin, X/Z is the ground, Y is up. Quest positions are used exactly as logged.</li>
        </ul>
      </details>
    </section>
  )
}
