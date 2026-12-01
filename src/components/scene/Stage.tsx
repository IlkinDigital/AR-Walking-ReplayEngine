import { Component, lazy, Suspense, useRef, type ReactNode } from 'react'
import { Box, Footprints, Maximize, Orbit, RotateCcw, Square, Tag } from 'lucide-react'
import { useLap, usePlayhead, usePlayheadKey } from '../../state/lapContext'
import { DEFAULT_CAMERA, useStudio, type CameraPreset } from '../../state/store'
import { lerpAt } from '../../playback/sampling'
import { nearestOnTrack } from '../../geometry/track'
import { fmtNum } from '../../lib/format'
import { IconButton } from '../timeline/Transport'
import { HudV1 } from './HudV1'

const SceneRoot = lazy(() => import('./SceneRoot'))

class SceneBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null }
  static getDerivedStateFromError(e: Error) {
    return { error: e.message || 'The 3D view could not start.' }
  }
  render() {
    if (this.state.error) {
      return (
        <div className="grid h-full place-items-center p-6">
          <div className="callout callout--danger max-w-md">
            <p className="font-semibold">The 3D view could not start.</p>
            <p className="mt-1">{this.state.error}</p>
            <p className="mt-1">This usually means WebGL is disabled or unavailable in this browser. Playback, the timeline and charts still work.</p>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

export function Stage() {
  const { model } = useLap()
  const v1 = model.v1

  return (
    <div className="relative min-h-0 flex-1 overflow-hidden bg-stage" id="stage">
      <SceneBoundary>
        <Suspense fallback={<div className="grid h-full place-items-center text-ink-3">Preparing 3D view…</div>}>
          <SceneRoot />
        </Suspense>
      </SceneBoundary>

      <div className="pointer-events-none absolute inset-0 p-3 sm:p-4">
        {v1 ? <HudV1 /> : <Hud />}
        <div className="absolute bottom-3 right-3 sm:bottom-auto sm:right-4 sm:top-4">
          <CameraBar />
        </div>
        {/* Status warnings (synthetic data, track moved, borrowed/nominal track, …) live in the
            top bar, Details and Validation panels, not over the 3D view. */}
        {/* Bottom-right, never above the camera bar: scrolls when the viewport is short. */}
        <div className="absolute bottom-4 right-4 top-[60px] hidden flex-col items-end justify-end sm:flex">
          {v1 ? <LegendV1 /> : <Legend />}
        </div>
      </div>
    </div>
  )
}

function Hud() {
  const { model } = useLap()
  const session = useStudio((s) => s.session)!
  const track = useStudio((s) => s.track)
  const capsuleMode = useStudio((s) => s.capsuleMode)
  const facing = useStudio((s) => s.facing)
  const xRef = useRef<HTMLSpanElement>(null)
  const yRef = useRef<HTMLSpanElement>(null)
  const zRef = useRef<HTMLSpanElement>(null)
  const devRef = useRef<HTMLSpanElement>(null)
  const alignedRef = useRef<HTMLSpanElement>(null)
  const alignedDevRef = useRef<HTMLSpanElement>(null)
  const near = useRef({ x: 0, z: 0, d: 0 })
  const aligned = model.view.aligned

  const overlayKey = usePlayheadKey(model, (_t, c) => `${model.state[c.i]}|${model.configIndex[c.i]}|${model.uncertain[c.i]}`)
  const capsuleKey = usePlayheadKey(model, (_t, c) => (model.target ? Number.isFinite(lerpAt(model.target.x, c)) : false))
  const inGap = usePlayheadKey(model, (t) => model.gaps.some(([a, b]) => t > a && t < b))

  usePlayhead(model, (_t, c) => {
    const x = lerpAt(model.x, c), y = lerpAt(model.y, c), z = lerpAt(model.z, c)
    if (xRef.current) xRef.current.textContent = fmtNum(x, 2)
    if (yRef.current) yRef.current.textContent = fmtNum(y, 2)
    if (zRef.current) zRef.current.textContent = fmtNum(z, 2)
    // The measurement always uses the RAW recorded position.
    if (devRef.current && track) devRef.current.textContent = fmtNum(nearestOnTrack(track.corners, x, z, near.current).d, 2)
    if (aligned) {
      const ax = lerpAt(model.view.x, c), az = lerpAt(model.view.z, c)
      if (alignedRef.current) alignedRef.current.textContent = `${fmtNum(ax, 2)}, ${fmtNum(az, 2)}`
      if (alignedDevRef.current && track) alignedDevRef.current.textContent = fmtNum(nearestOnTrack(track.corners, ax, az, near.current).d, 2)
    }
  })

  const [state, cfg, unc] = overlayKey.split('|').map(Number) as [number, number, number]
  const config = cfg >= 0 ? session.overlay.configs[cfg]! : null
  const label = config ? config.label.replace(/ · (BSOD|WHITE|UNSPECIFIED)$/, '') : null

  return (
    <div className="pointer-events-auto w-[min(300px,calc(100vw-1.5rem))] rounded-[2px] border border-edge bg-hud p-2 sm:p-3">
      <div
        className={`flex items-center gap-2 rounded-[2px] px-2 py-1.5 text-[12.5px] font-semibold ${
          state === 1 ? 'bg-overlay/15 text-overlay' : 'bg-surface-2 text-ink-2'
        }`}
        role="status"
        aria-live="polite"
      >
        <span className={`inline-block h-2 w-2 rounded-full ${state === 1 ? 'bg-overlay' : state === 0 ? 'bg-ink-3' : 'hatch-unknown ring-1 ring-unknown'}`} />
        {state === 1 ? 'Overlay active' : state === 0 ? 'Overlay off' : 'Overlay state unknown'}
        {label && <span className="ml-auto font-medium text-ink-2 num">{label}</span>}
      </div>
      {config && (
        <p className="mt-1 hidden px-0.5 text-[11px] text-ink-3 sm:block">
          {config.screen === 'UNSPECIFIED' ? 'Screen type not in marker' : `${config.screen === 'BSOD' ? 'BSOD' : 'White'} screen`} · manager state, not individual flashes
          {unc ? <span className="text-danger"> · uncertain after undecodable marker</span> : null}
        </p>
      )}

      <dl className="mt-2.5 hidden grid-cols-[auto_1fr_auto] sm:grid items-baseline gap-x-2 gap-y-1 text-[12px]">
        <dt className="text-ink-3">Headset</dt>
        <dd className="text-right num">
          <span ref={xRef}>—</span>, <span ref={yRef}>—</span>, <span ref={zRef}>—</span>
        </dd>
        <dd>
          <span className="tag tag--recorded">recorded</span>
        </dd>

        <dt className="text-ink-3">Deviation</dt>
        <dd className="text-right font-semibold text-deviation num">
          <span ref={devRef}>—</span> m
        </dd>
        <dd>
          <span className="tag tag--computed">raw</span>
        </dd>

        {aligned && (
          <>
            <dt className="text-illustrative">Shown at</dt>
            <dd className="text-right text-illustrative num">
              <span ref={alignedRef}>—</span>
            </dd>
            <dd>
              <span className="tag tag--sim">aligned</span>
            </dd>
            <dt className="text-illustrative">Deviation</dt>
            <dd className="text-right text-illustrative num">
              <span ref={alignedDevRef}>—</span> m
            </dd>
            <dd>
              <span className="tag tag--sim">diagnostic</span>
            </dd>
          </>
        )}

        <dt className="text-ink-3">Capsule</dt>
        <dd className="text-right text-ink-2">
          {capsuleMode === 'recorded' ? (capsuleKey ? 'shown' : 'no sample now') : capsuleMode === 'simulated' ? 'constant-speed drawing' : 'not shown'}
        </dd>
        <dd>
          {capsuleMode === 'recorded' ? <span className="tag tag--recorded" style={{ color: 'var(--target)' }}>recorded</span> : capsuleMode === 'simulated' ? <span className="tag tag--sim">simulated</span> : <span className="tag tag--na">unknown</span>}
        </dd>

        <dt className="text-ink-3">Facing</dt>
        <dd className="text-right text-ink-2">{facing === 'recorded' ? 'recorded quaternion' : facing === 'travel' ? 'travel direction' : 'not recorded'}</dd>
        <dd>{facing === 'recorded' ? <span className="tag tag--recorded">recorded</span> : facing === 'travel' ? <span className="tag tag--sim">illustrative</span> : <span className="tag tag--na">n/a</span>}</dd>
      </dl>
      <p className="mt-2 hidden text-[10.5px] text-ink-3 sm:block">
        Corner0-relative metres (X, Y, Z){track.source === 'custom' ? ' · custom track' : ''}{inGap ? <span className="text-warn"> · interpolating across a sample gap</span> : null}
      </p>
    </div>
  )
}

const PRESETS: { id: CameraPreset; label: string; icon: ReactNode }[] = [
  { id: 'iso', label: 'Isometric (1)', icon: <Box size={15} /> },
  { id: 'top', label: 'Top-down (2)', icon: <Square size={15} /> },
  { id: 'follow', label: 'Follow participant (3)', icon: <Footprints size={15} /> },
  { id: 'free', label: 'Free orbit (4)', icon: <Orbit size={15} /> },
]

function CameraBar() {
  const preset = useStudio((s) => s.camera.preset)
  const setCamera = useStudio((s) => s.setCamera)
  const fit = useStudio((s) => s.fitView)
  const cornerLabels = useStudio((s) => s.layers.cornerLabels)
  const setLayer = useStudio((s) => s.setLayer)
  return (
    <div className="pointer-events-auto flex items-center gap-1 rounded-[2px] border border-edge bg-hud p-1" role="toolbar" aria-label="Camera">
      {PRESETS.map((p) => (
        <IconButton key={p.id} label={p.label} pressed={preset === p.id} onClick={() => setCamera(p.id)}>
          <span className={preset === p.id ? 'text-headset' : ''}>{p.icon}</span>
        </IconButton>
      ))}
      <span className="mx-0.5 h-5 w-px bg-line" />
      <IconButton label="Fit view (F)" onClick={fit}>
        <Maximize size={15} />
      </IconButton>
      <IconButton label="Reset view (R)" onClick={() => setCamera(DEFAULT_CAMERA)}>
        <RotateCcw size={15} />
      </IconButton>
      <IconButton label={cornerLabels ? 'Hide corner labels' : 'Show corner labels'} pressed={cornerLabels} onClick={() => setLayer('cornerLabels', !cornerLabels)}>
        <span className={cornerLabels ? 'text-headset' : ''}>
          <Tag size={15} />
        </span>
      </IconButton>
      <span className="mx-0.5 h-5 w-px bg-line" />
      <HeightToggle />
    </div>
  )
}

/**
 * Display-only choice of where ground-plane drawings sit. Recorded coordinates,
 * the head pose and every computed value are identical in both views.
 */
function HeightToggle() {
  const view = useStudio((s) => s.heightView)
  const setView = useStudio((s) => s.setHeightView)
  return (
    <div className="seg" role="radiogroup" aria-label="Scene heights">
      <button
        type="button"
        role="radio"
        aria-checked={view === 'floor'}
        onClick={() => setView('floor')}
        title="Clean view: track, centerline, grid and markers on a floor under the avatar's feet; the body is built down from the recorded head to that floor. Display only: recorded coordinates are unchanged."
      >
        Floor
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={view === 'raw'}
        onClick={() => setView('raw')}
        title="Debug view: track corners, collider centerline and capsule start at their recorded heights, grid on the Corner0 plane (y = 0)."
      >
        Raw heights
      </button>
    </div>
  )
}

/** Where the grid and ground-plane drawings are, so the floor view is never mistaken for data. */
function FloorLegendRow() {
  const { model } = useLap()
  const view = useStudio((s) => s.heightView)
  if (view === 'raw') return <LegendRow swatch={<span className="block w-5 border-t border-ink-3" />} text="Lines at recorded heights" kind="recorded" />
  if (model.floorY === 0) return <LegendRow swatch={<span className="block w-5 border-t border-ink-3" />} text="Floor = Corner0 plane" kind="recorded" />
  return <LegendRow swatch={<span className="block w-5 border-t border-dashed border-ink-3" />} text={`Floor ${fmtNum(Math.abs(model.floorY), 2)} m ${model.floorY < 0 ? 'below' : 'above'} Corner0`} kind="illustrative" />
}

function Legend() {
  const { model } = useLap()
  const track = useStudio((s) => s.track)
  const capsuleMode = useStudio((s) => s.capsuleMode)
  const pathColor = useStudio((s) => s.pathColor)
  const showBody = useStudio((s) => s.showBody)
  return (
    <ul
      className="scroll-thin pointer-events-auto hidden max-h-full w-[236px] flex-col gap-1 overflow-y-auto rounded-[2px] border border-edge bg-hud px-3 py-2.5 text-[11.5px] sm:flex"
      aria-label="Legend"
    >
      <LegendRow swatch={<span className="block h-[3px] w-5 rounded bg-headset" />} text={`Headset path${pathColor === 'deviation' ? ' by deviation' : ''}`} kind={model.view.aligned ? 'aligned' : 'recorded'} />
      <LegendRow swatch={<span className="block h-2.5 w-2.5 rounded-full bg-headset ring-2 ring-headset/30" />} text="Head at headset camera" kind="recorded" />
      {showBody && <LegendRow swatch={<span className="block h-3.5 w-2 rounded-sm bg-ink-3/45" />} text="Body" kind="illustrative" />}
      {track && <LegendRow swatch={<span className={`block w-5 border-t-2 ${track.source === 'custom' ? 'border-dashed' : ''} border-reference`} />} text={track.source === 'custom' ? 'Custom track' : 'LabChase track'} kind="configured" />}
      <LegendRow swatch={<span className="block h-2.5 w-2.5 rounded-full border-2 border-target" />} text="Capsule start" kind="configured" />
      {model.view.aligned && <LegendRow swatch={<span className="block w-5 border-t border-dashed border-illustrative" />} text="Path as recorded" kind="recorded" />}
      {track && <LegendRow swatch={<span className="block h-[2px] w-4 bg-deviation" />} text="Nearest point" kind="computed" />}
      <FloorLegendRow />
      <LegendRow swatch={<span className="block h-[5px] w-5 bg-overlay/70" />} text="Overlay manager on" kind="recorded" />
      <LegendRow swatch={<span className="block h-3 w-3 border-2 border-overlay bg-[#0a5bd3]" />} text="Overlay screen marker" kind="recorded" />
      {capsuleMode === 'recorded' && <LegendRow swatch={<span className="block h-3.5 w-2 rounded-full bg-target" />} text="Capsule" kind="recorded" />}
      {capsuleMode === 'simulated' && <LegendRow swatch={<span className="block h-3.5 w-2 rounded-full border border-dashed border-illustrative" />} text="Capsule" kind="simulated" />}
    </ul>
  )
}

function LegendRow({ swatch, text, kind }: { swatch: ReactNode; text: string; kind: 'recorded' | 'computed' | 'configured' | 'illustrative' | 'simulated' | 'aligned' | 'reconstructed' | 'marker' }) {
  const cls = kind === 'recorded' ? 'text-headset' : kind === 'configured' ? 'text-reference' : kind === 'computed' ? 'text-deviation' : kind === 'reconstructed' ? 'text-centerline' : 'text-illustrative italic'
  return (
    <li className="flex items-center gap-2 whitespace-nowrap">
      <span className="grid w-5 place-items-center">{swatch}</span>
      <span className="text-ink-2">{text}</span>
      <span className={`ml-auto text-[10.5px] ${cls}`}>{kind}</span>
    </li>
  )
}

function LegendV1() {
  const { model } = useLap()
  const v = model.v1!
  const layers = useStudio((s) => s.layers)
  const showBody = useStudio((s) => s.showBody)
  const deviationRef = useStudio((s) => s.deviationRef)
  const track = model.track
  return (
    <details open className="scroll-thin pointer-events-auto hidden max-h-full w-[248px] overflow-y-auto rounded-[2px] border border-edge bg-hud px-3 py-2 text-[11.5px] sm:block">
      <summary className="cursor-pointer text-[11px] text-ink-3">Legend · provenance</summary>
    <ul className="mt-1.5 flex flex-col gap-1" aria-label="Legend">
      <LegendRow swatch={<span className="block h-[3px] w-5 rounded bg-headset" />} text="Headset path (breaks at gaps)" kind="recorded" />
      <LegendRow swatch={<span className="block h-2.5 w-2.5 rounded-full bg-headset ring-2 ring-headset/30" />} text="Headset pose + rotation" kind="recorded" />
      {layers.headRay && model.quaternion && <LegendRow swatch={<span className="block w-5 border-t border-ink-strong" />} text="Head-forward (not gaze)" kind="recorded" />}
      {v.trackingLoss.length > 0 && <LegendRow swatch={<span className="block h-3 w-[2px] bg-danger" />} text="Tracking lost" kind="recorded" />}
      {showBody && <LegendRow swatch={<span className="block h-3.5 w-2 rounded-sm bg-ink-3/45" />} text={layers.gait ? 'Body and gait' : 'Body'} kind="illustrative" />}
      {v.capsule && <LegendRow swatch={<span className="block h-3.5 w-2 rounded-full bg-target" />} text="Capsule pose" kind="recorded" />}
      {v.capsule && layers.capsulePath && <LegendRow swatch={<span className="block h-[2px] w-5 bg-target/70" />} text="Capsule trajectory" kind="recorded" />}
      {track && layers.route && (
        <LegendRow
          swatch={<span className={`block w-5 border-t-2 ${track.source !== 'recorded' || track.borrowedFromLap != null ? 'border-dashed' : ''} border-reference`} />}
          text={track.source === 'recorded' ? (track.borrowedFromLap != null ? `Route (lap ${track.borrowedFromLap} corners)` : 'Waypoint route (corners)') : 'Nominal route'}
          kind={track.source === 'recorded' ? 'recorded' : 'configured'}
        />
      )}
      {v.centerline && layers.centerline && <LegendRow swatch={<span className="block w-5 border-t-2 border-dashed border-centerline" />} text="Walking centerline" kind="reconstructed" />}
      {(track || v.centerline) && <LegendRow swatch={<span className="block h-[2px] w-4 bg-deviation" />} text={deviationRef === 'centerline' && v.centerline ? 'Nearest centerline point' : 'Nearest route point'} kind="computed" />}
      <FloorLegendRow />
      <LegendRow swatch={<span className="block h-[5px] w-5 bg-overlay/70" />} text="Overlay enabled" kind="recorded" />
      <LegendRow swatch={<span className="block h-3 w-3 border-2 border-overlay bg-[#0a5bd3]" />} text="Overlay marker (lit = GO active)" kind="marker" />
    </ul>
    </details>
  )
}
