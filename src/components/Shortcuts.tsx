import { useEffect } from 'react'
import { Dialog } from 'radix-ui'
import { X } from 'lucide-react'
import { playback, SPEEDS } from '../playback/controller'
import { DEFAULT_CAMERA, useStudio } from '../state/store'
import { currentModel } from '../state/lapContext'
import { jumpEvent, stepSample } from './timeline/Transport'

const SHORTCUTS: [string, string][] = [
  ['Space', 'Play or pause'],
  ['← / →', 'Previous / next sample'],
  ['Shift + ← / →', 'Back / forward 1 second'],
  ['Home / End', 'Lap start / end'],
  ['[ / ]', 'Slower / faster'],
  ['P / N', 'Previous / next lap'],
  [', / .', 'Previous / next recorded event (v1)'],
  ['1 2 3 4', 'Isometric, top-down, follow, free orbit'],
  ['F / R', 'Fit view / reset view'],
  ['?', 'Show this list'],
]

function isTyping(el: EventTarget | null) {
  const n = el as HTMLElement | null
  if (!n) return false
  const tag = n.tagName
  return tag === 'TEXTAREA' || tag === 'SELECT' || (tag === 'INPUT' && !['range', 'checkbox', 'radio'].includes((n as HTMLInputElement).type)) || n.isContentEditable
}

/** Global keyboard control; inert while typing in a field or when no recording is open. */
export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return
      const s = useStudio.getState()
      if (e.key === '?') {
        s.setHelpOpen(true)
        e.preventDefault()
        return
      }
      if (!s.session && !s.v1) return
      const lap = s.laps[s.lapIndex]
      if (!lap) return
      const onRange = (e.target as HTMLElement | null)?.tagName === 'INPUT'
      switch (e.key) {
        case ' ':
          if ((e.target as HTMLElement)?.tagName === 'BUTTON') return
          playback.toggle()
          break
        case 'ArrowLeft':
        case 'ArrowRight': {
          if (onRange) return
          const dir = e.key === 'ArrowRight' ? 1 : -1
          if (e.shiftKey) {
            playback.pause()
            playback.seek(playback.time + dir)
          } else if (currentModel.current) stepSample(currentModel.current, dir)
          break
        }
        case 'Home':
          playback.pause()
          playback.seek(0)
          break
        case 'End':
          playback.pause()
          playback.seek(playback.duration)
          break
        case '[':
        case ']': {
          const i = SPEEDS.indexOf(playback.rate)
          playback.setRate(SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, i + (e.key === ']' ? 1 : -1)))]!)
          break
        }
        case ',':
        case '.':
          if (currentModel.current) jumpEvent(currentModel.current, e.key === '.' ? 1 : -1)
          break
        case 'n':
        case 'N':
          s.setLap(s.lapIndex + 1)
          break
        case 'p':
        case 'P':
          s.setLap(s.lapIndex - 1)
          break
        case '1':
          s.setCamera('iso')
          break
        case '2':
          s.setCamera('top')
          break
        case '3':
          s.setCamera('follow')
          break
        case '4':
          s.setCamera('free')
          break
        case 'f':
        case 'F':
          s.fitView()
          break
        case 'r':
        case 'R':
          s.setCamera(DEFAULT_CAMERA)
          break
        default:
          return
      }
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

export function ShortcutsDialog() {
  const open = useStudio((s) => s.helpOpen)
  const setOpen = useStudio((s) => s.setHelpOpen)
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[min(420px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-[3px] border border-line bg-surface p-5 shadow-[0_8px_24px_rgba(0,0,0,0.6)]">
          <div className="flex items-center justify-between">
            <Dialog.Title className="text-[15px] font-semibold">Keyboard shortcuts</Dialog.Title>
            <Dialog.Close className="btn btn--quiet btn--icon" aria-label="Close">
              <X size={15} />
            </Dialog.Close>
          </div>
          <Dialog.Description className="mt-1 text-[12px] text-ink-3">Shortcuts pause while you type in a field.</Dialog.Description>
          <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 text-[13px]">
            {SHORTCUTS.map(([k, v]) => (
              <div key={k} className="contents">
                <dt>
                  <kbd className="rounded border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-[11.5px]">{k}</kbd>
                </dt>
                <dd className="m-0 text-ink-2">{v}</dd>
              </div>
            ))}
          </dl>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
