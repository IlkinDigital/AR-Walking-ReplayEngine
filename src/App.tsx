import { useEffect, useState } from 'react'
import { Tooltip } from 'radix-ui'
import { useStudio } from './state/store'
import { LapProvider } from './state/lapContext'
import { TopBar } from './components/TopBar'
import { EmptyState } from './components/EmptyState'
import { Stage } from './components/scene/Stage'
import { Transport } from './components/timeline/Transport'
import { ChartPanel } from './components/charts/MetricChart'
import { Inspector } from './components/panels/Inspector'
import { InspectorV1 } from './components/panels/InspectorV1'
import { useLap } from './state/lapContext'
import { fromDataTransfer } from './data/import/browser'
import { ShortcutsDialog, useShortcuts } from './components/Shortcuts'

function Workbench() {
  const error = useStudio((s) => s.loadError)
  const isV1 = useStudio((s) => s.v1 !== null)
  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 gap-px bg-bg lg:grid-cols-[minmax(0,1fr)_340px] 2xl:grid-cols-[minmax(0,1fr)_380px]">
      <main id="main" className="flex min-h-[calc(100dvh-35px)] flex-col gap-px bg-bg lg:min-h-0">
        <h1 className="sr-only">Replay of the selected lap</h1>
        {error && (
          <div className="callout callout--danger m-3 mb-0" role="alert">
            The new file could not be read, so the previous recording is still shown. {error}
          </div>
        )}
        <div className="panel flex min-h-[340px] flex-1 flex-col">
          <ViewportTab />
          <Stage />
        </div>
        <div className="panel">
          <div className="panel-tab">
            <span className="panel-tab__title">Timeline</span>
            <span className="text-ink-3">{isV1 ? 'Recorded lap state · overlay enabled / GameObject / flashing · events · elapsed_s' : 'Overlay-manager lane · lap scrubber · whole recording'}</span>
          </div>
          <Transport />
        </div>
        <ChartPanel />
      </main>
      {isV1 ? <InspectorV1 /> : <Inspector />}
    </div>
  )
}

function ViewportTab() {
  const preset = useStudio((s) => s.camera.preset)
  const { model } = useLap()
  const track = model.track
  const names = { iso: 'Perspective', top: 'Top', follow: 'Follow', free: 'Free orbit' } as const
  const sides = model.v1?.geometry?.sides
  const trackText = model.v1
    ? track?.source === 'recorded'
      ? `recorded corners ${sides ? `${sides[1]!.toFixed(3)} × ${sides[0]!.toFixed(3)} m` : ''}${track.borrowedFromLap != null ? ` (lap ${track.borrowedFromLap})` : ''}${model.v1.direction ? ` · capsule ${model.v1.direction} (recorded)` : ''}`
      : track ? 'nominal track (not recorded)' : 'no recorded track'
    : `${track?.source === 'custom' ? 'custom track' : 'LabChase track 36.534 × 14.7'} · capsule travels counter-clockwise`
  return (
    <div className="panel-tab">
      <span className="panel-tab__title">Viewport</span>
      <span className="truncate text-ink-3">
        {names[preset]} · Corner0-relative · metres · {trackText}
      </span>
    </div>
  )
}

function DropZone() {
  const [over, setOver] = useState(false)
  useEffect(() => {
    let depth = 0
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files')
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return
      depth++
      setOver(true)
    }
    const leave = () => {
      depth = Math.max(0, depth - 1)
      if (!depth) setOver(false)
    }
    const overFn = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault()
    }
    const drop = (e: DragEvent) => {
      if (!hasFiles(e) || !e.dataTransfer) return
      e.preventDefault()
      depth = 0
      setOver(false)
      // Folders, several CSVs, a ZIP, a legacy CSV or a track JSON: detected from content.
      void fromDataTransfer(e.dataTransfer).then(
        (files) => useStudio.getState().openFiles(files),
        (err: unknown) => useStudio.setState({ loadError: `The dropped files could not be read: ${(err as Error)?.message ?? String(err)}`, importNotes: [] }),
      )
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragleave', leave)
    window.addEventListener('dragover', overFn)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('dragover', overFn)
      window.removeEventListener('drop', drop)
    }
  }, [])
  if (!over) return null
  return (
    <div className="pointer-events-none fixed inset-3 z-50 grid place-items-center rounded-[3px] border-2 border-dashed border-accent bg-stage/90">
      <p className="text-[16px] font-semibold">Drop a session folder, the four CSVs, a ZIP, a legacy Quest CSV, or a track JSON</p>
    </div>
  )
}

export default function App() {
  const session = useStudio((s) => s.session ?? s.v1)
  const theme = useStudio((s) => s.theme)
  useShortcuts()
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#161616' : '#ececec')
  }, [theme])

  return (
    <Tooltip.Provider delayDuration={350}>
      <a href="#main" className="skip-link">
        Skip to replay
      </a>
      <div className="flex min-h-dvh flex-col lg:h-dvh">
        <TopBar />
        {session ? (
          <LapProvider>
            <Workbench />
          </LapProvider>
        ) : (
          <EmptyState />
        )}
      </div>
      <DropZone />
      <ShortcutsDialog />
    </Tooltip.Provider>
  )
}
