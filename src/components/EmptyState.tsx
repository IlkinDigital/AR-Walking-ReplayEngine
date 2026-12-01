import { useRef } from 'react'
import { FileUp, FlaskConical, FolderOpen } from 'lucide-react'
import { useStudio } from '../state/store'
import { FileInputs } from './TopBar'
import { supportsDirectoryInput } from '../data/import/browser'

/** First screen: what this does, the two ways in, and what each input unlocks. */
export function EmptyState() {
  const loadDemo = useStudio((s) => s.loadDemo)
  const loadV1Demo = useStudio((s) => s.loadV1Demo)
  const error = useStudio((s) => s.loadError)
  const notes = useStudio((s) => s.importNotes)
  const importing = useStudio((s) => s.importing)
  const input = useRef<HTMLInputElement>(null)
  const folder = useRef<HTMLInputElement>(null)

  return (
    <main id="main" className="relative grid min-h-0 flex-1 place-items-center overflow-auto bg-bg p-4">
      <div className="grid w-full max-w-[1100px] gap-px border border-edge bg-bg md:grid-cols-[420px_1fr]">
        <div className="panel">
          <div className="panel-tab">
            <span className="panel-tab__title">Open recording</span>
          </div>
          <div className="p-5">
          <h1 className="text-[22px] font-medium leading-tight text-ink-strong">Replay an AR Walking Session</h1>
          <p className="mt-3 text-[13px] leading-relaxed text-ink-2">
            Open a Quest 3 session to replay the recorded headset and capsule poses on the track geometry recorded for each lap, with every overlay event on one elapsed_s clock.
          </p>
          <div className="mt-6 flex flex-wrap gap-2">
            {supportsDirectoryInput() && (
              <button type="button" className="btn btn--primary btn--lg" onClick={() => folder.current?.click()}>
                <FolderOpen size={15} /> Open session folder
              </button>
            )}
            <button type="button" className={`btn btn--lg ${supportsDirectoryInput() ? '' : 'btn--primary'}`} onClick={() => input.current?.click()}>
              <FileUp size={15} /> Open files or ZIP
            </button>
            <FileInputs fileRef={input} folderRef={folder} />
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className="btn btn--quiet" onClick={loadV1Demo}>
              <FlaskConical size={15} /> Try the Quest session demo
            </button>
            <button type="button" className="btn btn--quiet" onClick={loadDemo}>
              <FlaskConical size={15} /> Try the demo (legacy CSV)
            </button>
          </div>
          <p className="mt-2 text-[11.5px] text-ink-3">{importing ? 'Reading files…' : 'You can also drop a folder, the CSVs or a ZIP anywhere on this page. Files are read locally; nothing is uploaded.'}</p>
          {error && (
            <div className="callout callout--danger mt-5" role="alert">
              <p className="font-semibold">These files could not be opened.</p>
              <p className="mt-0.5">{error}</p>
              {notes.length > 0 && (
                <ul className="mt-1 list-disc pl-4">
                  {notes.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <dl className="-mx-5 mt-6 border-t border-edge text-[12px]">
            {(
              [
                ['samples.csv', 'Required. Head and capsule pose (position + quaternion), tracking, overlay snapshots, target angles.'],
                ['events.csv', 'Lap start/end and status, overlay show/hide, every GameObject toggle, commands. Without it, overlay timing is sample-resolution only.'],
                ['corners.csv', 'Runtime track corners per lap. Without it no track is drawn (the nominal layout is opt-in).'],
                ['centerline_colliders.csv', 'Walking-centerline colliders per lap, for centerline deviation.'],
                ['Legacy CSV', 'Older single-file recordings (Time, Position.x/y/z, Flashing…) still open with the original parser and its limits.'],
              ] as const
            ).map(([k, v]) => (
              <div key={k} className="grid grid-cols-[150px_1fr] gap-3 border-b border-line-soft px-5 py-2.5">
                <dt className="font-mono text-[11.5px] font-medium text-ink-strong">{k}</dt>
                <dd className="m-0 text-ink-2">{v}</dd>
              </div>
            ))}
          </dl>
          </div>
        </div>
        <div className="panel hidden flex-col md:flex">
          <div className="panel-tab">
            <span className="panel-tab__title">Track preview</span>
            <span className="text-ink-3">Schematic · top · Corner0-relative</span>
          </div>
          <div className="grid flex-1 place-items-center bg-stage p-4">
            <TrackSketch />
          </div>
        </div>
      </div>
    </main>
  )
}

/**
 * A schematic of what the replay shows, drawn once at the real 36.534 × 14.7 m
 * aspect ratio and in the replay's top-down orientation (+X right, +Z up):
 * the track, a wandering headset path and an overlay-active stretch.
 */
function TrackSketch() {
  // Track: Corner0 (60,287) → Corner1 (60,110) → Corner2 (500,110) → Corner3 (500,287); 440 × 177 px ≈ 36.534 : 14.7.
  const trail = 'M 90 292 C 66 292, 54 260, 58 220 C 62 180, 52 140, 60 120 S 76 104, 104 107 C 200 101, 330 115, 470 106 C 490 105, 503 118, 503 150 C 500 200, 508 245, 498 280'
  const path = trail + ' C 492 289, 472 292, 440 291 C 340 285, 220 296, 140 290 S 100 293, 90 292'
  const corners: [number, number, string][] = [
    [60, 287, 'Corner0'],
    [60, 110, 'Corner1'],
    [500, 110, 'Corner2'],
    [500, 287, 'Corner3'],
  ]
  return (
    <figure className="m-0 w-full" aria-hidden>
      <svg viewBox="0 0 560 360" className="h-auto w-full">
        <defs>
          <pattern id="sketch-grid" width="24" height="24" patternUnits="userSpaceOnUse">
            <path d="M 24 0 L 0 0 0 24" fill="none" stroke="var(--line-soft)" strokeWidth="1" />
          </pattern>
        </defs>
        <rect width="560" height="360" fill="url(#sketch-grid)" />
        <rect x="60" y="110" width="440" height="177" fill="none" stroke="var(--reference)" strokeWidth="2" />
        {corners.map(([x, y, l]) => (
          <g key={l}>
            <circle cx={x} cy={y} r="4" fill="var(--reference)" />
            <text x={x + (x < 200 ? -8 : 8)} y={y + (y > 200 ? 20 : -10)} fontSize="11.5" fill="var(--text-3)" textAnchor={x < 200 ? 'start' : 'end'}>
              {l}
            </text>
          </g>
        ))}
        <path d={path} fill="none" stroke="var(--headset)" strokeOpacity="0.28" strokeWidth="2" />
        <path className="sketch-draw" d={trail} fill="none" stroke="var(--headset)" strokeWidth="3" strokeLinecap="round" pathLength={1} />
        <path d="M 104 107 C 200 101, 330 115, 470 106" fill="none" stroke="var(--overlay)" strokeWidth="10" strokeOpacity="0.32" strokeLinecap="round" />
        <circle cx="89" cy="287" r="3.5" fill="none" stroke="var(--target)" strokeWidth="1.5" />
        <g transform="translate(498 280)">
          <circle r="7" fill="var(--headset)" />
          <circle r="2.5" fill="var(--text)" />
        </g>
        <line x1="498" y1="280" x2="500" y2="280" stroke="var(--deviation)" strokeWidth="2" />
        <text x="280" y="90" fontSize="12" fill="var(--overlay)" textAnchor="middle">
          overlay manager on
        </text>
        <text x="280" y="322" fontSize="11.5" fill="var(--reference)" textAnchor="middle">
          36.534 m
        </text>
        <text x="40" y="202" fontSize="11.5" fill="var(--reference)" textAnchor="middle" transform="rotate(-90 40 202)">
          14.7 m
        </text>
        <text x="280" y="348" fontSize="12" fill="var(--text-3)" textAnchor="middle">
          schematic only: headset path, track corners and an overlay-enabled stretch
        </text>
      </svg>
    </figure>
  )
}
