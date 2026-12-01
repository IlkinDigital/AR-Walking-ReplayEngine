import { useRef } from 'react'
import { DropdownMenu } from 'radix-ui'
import { Download, FileUp, FolderOpen, Keyboard, Moon, Sun, X } from 'lucide-react'
import { selectRecordedTarget, useStudio } from '../state/store'
import { buildLapModel } from '../state/lapModel'
import { composeScreenshot, lapToCsv, sessionSummary } from '../data/export'
import { captureRef } from './scene/SceneContext'
import { download, fmtLapTime } from '../lib/format'
import { playback } from '../playback/controller'
import { IconButton } from './timeline/Transport'
import { fromFileList, supportsDirectoryInput } from '../data/import/browser'
import { lapToCsvV1, sessionSummaryV1 } from '../data/exportV1'
import { currentModel } from '../state/lapContext'

/** Any selection of files (CSV, several CSVs, ZIP): format is detected from content. */
export function openFiles(list: FileList | File[]) {
  void fromFileList(list).then(
    (files) => useStudio.getState().openFiles(files),
    (err: unknown) => useStudio.setState({ loadError: `The selected files could not be read: ${(err as Error)?.message ?? String(err)}`, importNotes: [] }),
  )
}

/** Kept for callers that open one legacy CSV. */
export function openQuestFile(file: File) {
  openFiles([file])
}

/** Hidden inputs for files (multi, CSV/ZIP) and a whole folder (where supported). */
export function FileInputs({ fileRef, folderRef }: { fileRef: React.RefObject<HTMLInputElement | null>; folderRef: React.RefObject<HTMLInputElement | null> }) {
  return (
    <>
      <input
        ref={fileRef}
        type="file"
        multiple
        accept=".csv,.zip,text/csv,application/zip"
        className="sr-only"
        tabIndex={-1}
        data-testid="file-input"
        onChange={(e) => {
          if (e.target.files?.length) openFiles(e.target.files)
          e.target.value = ''
        }}
      />
      <input
        ref={(el) => {
          folderRef.current = el
          if (el) el.setAttribute('webkitdirectory', '')
        }}
        type="file"
        multiple
        className="sr-only"
        tabIndex={-1}
        data-testid="folder-input"
        onChange={(e) => {
          if (e.target.files?.length) openFiles(e.target.files)
          e.target.value = ''
        }}
      />
    </>
  )
}

export function TopBar() {
  const legacy = useStudio((s) => s.session)
  const v1 = useStudio((s) => s.v1)
  const session = legacy ? { name: legacy.source.fileName, synthetic: legacy.source.synthetic } : v1 ? { name: v1.label, synthetic: v1.synthetic } : null
  const importing = useStudio((s) => s.importing)
  const theme = useStudio((s) => s.theme)
  const setTheme = useStudio((s) => s.setTheme)
  const setHelp = useStudio((s) => s.setHelpOpen)
  const close = useStudio((s) => s.closeSession)
  const input = useRef<HTMLInputElement>(null)
  const folder = useRef<HTMLInputElement>(null)

  return (
    <header className="flex h-[34px] shrink-0 items-center gap-3 border-b border-edge bg-surface-2 px-3">
      <div className="flex items-center gap-2.5">
        <svg width="18" height="18" viewBox="0 0 32 32" aria-hidden>
          <rect x="5" y="8" width="22" height="16" rx="1.5" fill="none" stroke="var(--reference)" strokeWidth="2" />
          <path d="M8 21 C 13 11, 19 25, 24 12" fill="none" stroke="var(--headset)" strokeWidth="2.6" strokeLinecap="round" />
          <circle cx="24" cy="12" r="2.8" fill="var(--overlay)" />
        </svg>
        <span className="text-[14.5px] font-semibold tracking-[-0.01em]">AR Walking Replay Engine</span>
      </div>
      {session && (
        <div className="hidden min-w-0 items-center gap-2 border-l border-line pl-3 text-[12px] text-ink-2 md:flex">
          <span className="truncate" title={session.name}>
            {session.name}
          </span>
          {v1 && <span className="tag">v1 session</span>}
          {legacy && <span className="tag">legacy CSV</span>}
          {session.synthetic && <span className="flag flag--synthetic">Synthetic</span>}
          <button type="button" className="btn btn--quiet btn--icon !h-6 !w-6" aria-label="Close recording" title="Close recording" onClick={() => window.confirm('Close this recording? Anything not exported is cleared from the view.') && close()}>
            <X size={13} />
          </button>
        </div>
      )}
      <div className="ml-auto flex items-center gap-1.5">
        {importing && <span className="text-[11.5px] text-ink-3" role="status">Reading files…</span>}
        {supportsDirectoryInput() && (
          <button type="button" className="btn btn--quiet" onClick={() => folder.current?.click()} title="Open a session folder (samples.csv, events.csv, corners.csv, centerline_colliders.csv)">
            <FolderOpen size={14} /> <span className="hidden md:inline">Open folder</span>
          </button>
        )}
        <button type="button" className="btn" onClick={() => input.current?.click()} title="Open the four session CSVs, a ZIP, samples.csv alone, or a legacy Quest CSV">
          <FileUp size={14} /> <span className="hidden sm:inline">Open files</span>
        </button>
        <FileInputs fileRef={input} folderRef={folder} />
        {session && <ExportMenu />}
        <IconButton label="Keyboard shortcuts (?)" onClick={() => setHelp(true)}>
          <Keyboard size={15} />
        </IconButton>
        <IconButton label={theme === 'dark' ? 'Light presentation mode' : 'Dark mode'} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
          {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
        </IconButton>
      </div>
    </header>
  )
}

function ExportMenu() {
  const run = (kind: 'csv' | 'json' | 'png') => {
    const s = useStudio.getState()
    if (s.v1) {
      const v1 = s.v1
      const m = currentModel.current
      const prefix = v1.synthetic ? 'SYNTHETIC_' : ''
      const base = v1.sessionId.replace(/[^\w.-]+/g, '_')
      if (!m?.v1) return
      const lapSlug = `lap${m.v1.lap.lapId}${m.v1.lap.part > 1 ? `-part${m.v1.lap.part}` : ''}`
      if (kind === 'csv') download(`${prefix}${base}_${lapSlug}.csv`, lapToCsvV1(m), 'text/csv')
      else if (kind === 'json') download(`${prefix}${base}_summary.json`, JSON.stringify(sessionSummaryV1(v1), null, 2), 'application/json')
      else {
        const shot = captureRef.current?.()
        if (!shot) return
        const flags = [v1.synthetic && 'SYNTHETIC DATA', m.track?.borrowedFromLap != null && 'BORROWED TRACK', m.track?.source === 'canonical' && 'NOMINAL TRACK', m.v1.trackMove && 'TRACK MOVED MID-LAP'].filter(Boolean) as string[]
        const caption = [
          `${v1.sessionId} · ${m.v1.lap.label} · lap ${fmtLapTime(playback.time)} · elapsed_s ${(m.v1.t0 + playback.time).toFixed(3)}`,
          `Corner0-relative metres · recorded headset and capsule poses · track ${m.track?.source === 'recorded' ? 'from recorded corners' : m.track ? 'nominal (not recorded)' : 'not recorded'} · body and gait illustrative · overlay marker not calibrated`,
        ]
        void composeScreenshot(shot, caption, flags).then((blob) => blob && download(`${prefix}${base}_${lapSlug}_${playback.time.toFixed(2)}s.png`, blob))
      }
      return
    }
    const session = s.session
    const lap = s.laps[s.lapIndex]
    if (!session || !lap) return
    const target = selectRecordedTarget(s)
    const prefix = session.source.synthetic ? 'SYNTHETIC_' : ''
    const base = session.source.fileName.replace(/\.csv$/i, '')
    const lapSlug = lap.label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-$/, '')
    if (kind === 'csv') {
      const m = buildLapModel(session, lap, s.track, target, s.alignment)
      download(`${prefix}${base}_${lapSlug}.csv`, lapToCsv(m, session, s.track), 'text/csv')
    } else if (kind === 'json') {
      download(`${prefix}${base}_summary.json`, JSON.stringify(sessionSummary(session, s.laps, s.lapWarnings, s.track, target, s.alignment), null, 2), 'application/json')
    } else {
      const shot = captureRef.current?.()
      if (!shot) return
      const flags = [session.source.synthetic && 'SYNTHETIC DATA', s.track.source === 'custom' && 'CUSTOM TRACK', s.alignment.enabled && 'DIAGNOSTIC ALIGNMENT', s.capsuleMode === 'simulated' && 'SIMULATED CAPSULE'].filter(Boolean) as string[]
      const caption = [
        `${session.source.fileName} · ${lap.label} · lap time ${fmtLapTime(playback.time)}`,
        `Corner0-relative metres · reference = ${s.track.source === 'custom' ? 'custom corners for this session' : 'LabChase track 36.534 × 14.7 m'} · ${s.alignment.enabled ? `path shown with diagnostic alignment (yaw ${s.alignment.yawDeg}°, dx ${s.alignment.dx} m, dz ${s.alignment.dz} m)` : 'path as recorded'} · body illustrative`,
      ]
      void composeScreenshot(shot, caption, flags).then((blob) => blob && download(`${prefix}${base}_${lapSlug}_${playback.time.toFixed(2)}s.png`, blob))
    }
  }
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" className="btn">
          <Download size={14} /> <span className="hidden sm:inline">Export</span>
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu" align="end" sideOffset={6}>
          <DropdownMenu.Item className="menu__item" onSelect={() => run('csv')}>
            Current lap as CSV
            <span className="menu__hint">recorded + computed columns</span>
          </DropdownMenu.Item>
          <DropdownMenu.Item className="menu__item" onSelect={() => run('json')}>
            Session summary JSON
            <span className="menu__hint">laps, overlay intervals, warnings</span>
          </DropdownMenu.Item>
          <DropdownMenu.Item className="menu__item" onSelect={() => run('png')}>
            3D view as PNG
            <span className="menu__hint">with a provenance caption</span>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
