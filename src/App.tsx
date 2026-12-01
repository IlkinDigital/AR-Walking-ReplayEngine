import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { ChevronDown } from 'lucide-react'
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
import { Splitter } from './components/Splitter'

function Workbench() {
  const error = useStudio((s) => s.loadError)
  const isV1 = useStudio((s) => s.v1 !== null)
  const layout = useStudio((s) => s.layout)
  const setLayout = useStudio((s) => s.setLayout)
  const [root, rootSize] = useSize<HTMLDivElement>()
  const [main, mainSize] = useSize<HTMLElement>()
  const [dock, dockSize] = useSize<HTMLDivElement>()
  const [side, sideSize] = useSize<HTMLDivElement>()
  const rootW = rootSize.w || window.innerWidth
  const mainH = mainSize.h || window.innerHeight
  const vars = {
    '--side-w': layout.sideW ? `${layout.sideW}px` : 'var(--side-w-default)',
    ...(layout.dockH ? { '--dock-h': `${layout.dockH}px` } : {}),
  } as CSSProperties

  return (
    <div ref={root} className="workbench grid min-h-0 flex-1 grid-cols-1 gap-px bg-bg lg:grid-cols-[minmax(0,1fr)_var(--side-w)]" style={vars}>
      <main ref={main} id="main" className="flex min-h-[calc(100dvh-35px)] flex-col gap-px bg-bg lg:min-h-0">
        <h1 className="sr-only">Replay of the selected lap</h1>
        {error && (
          <div className="callout callout--danger m-3 mb-0" role="alert">
            The new file could not be read, so the previous recording is still shown. {error}
          </div>
        )}
        <div className="panel flex min-h-[340px] flex-1 flex-col lg:min-h-[160px]">
          <ViewportTab />
          <Stage />
        </div>
        <div ref={dock} className={`relative flex min-h-0 flex-col ${layout.dockH ? 'lg:h-[var(--dock-h)] lg:max-h-[calc(100%-160px)]' : 'lg:max-h-[46%]'}`}>
          <Splitter
            orientation="horizontal"
            label="Resize viewport and timeline"
            value={layout.dockH ?? dockSize.h}
            min={DOCK_MIN}
            max={Math.max(DOCK_MIN, mainH - 160)}
            invert
            sizeAt={(_, y) => (main.current ? main.current.getBoundingClientRect().bottom - y : 300)}
            onSize={(dockH) => setLayout({ dockH })}
            onReset={() => setLayout({ dockH: null })}
          />
          <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-px lg:overflow-y-auto">
            <TimelinePanel isV1={isV1} />
            <ChartPanel />
          </div>
        </div>
      </main>
      <div ref={side} className="relative grid min-h-0 grid-rows-[minmax(0,1fr)]">
        <Splitter
          orientation="vertical"
          label="Resize details panel"
          value={layout.sideW ?? sideSize.w}
          min={SIDE_MIN}
          max={Math.max(SIDE_MIN, rootW - 480)}
          invert
          sizeAt={(x) => (root.current ? root.current.getBoundingClientRect().right - x : 340)}
          onSize={(sideW) => setLayout({ sideW })}
          onReset={() => setLayout({ sideW: null })}
        />
        {isV1 ? <InspectorV1 /> : <Inspector />}
      </div>
    </div>
  )
}

const DOCK_MIN = 64

/** Live border-box size of an element. */
function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize((p) => (p.w === el.offsetWidth && p.h === el.offsetHeight ? p : { w: el.offsetWidth, h: el.offsetHeight })))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, size] as const
}
const SIDE_MIN = 260

function TimelinePanel({ isV1 }: { isV1: boolean }) {
  const open = useStudio((s) => s.layout.timelineOpen)
  const setLayout = useStudio((s) => s.setLayout)
  return (
    <section className="panel" aria-label="Timeline">
      <div className="panel-tab">
        <button type="button" className="panel-tab__title cursor-pointer border-0 font-[inherit] text-[11.5px]" aria-expanded={open} onClick={() => setLayout({ timelineOpen: !open })}>
          <ChevronDown size={13} className={`transition-transform ${open ? '' : '-rotate-90'}`} />
          Timeline
        </button>
        <span className="truncate text-ink-3">
          {open ? (isV1 ? 'Recorded lap state · overlay enabled / GameObject / flashing · events · elapsed_s' : 'Overlay-manager lane · lap scrubber · whole recording') : 'Collapsed · playback controls and scrubber only'}
        </span>
      </div>
      <Transport lanes={open} />
    </section>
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
