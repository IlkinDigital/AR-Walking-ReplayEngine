import { useRef, type KeyboardEvent, type PointerEvent } from 'react'

/**
 * A drag handle between two panels. The parent turns a pointer position into a
 * size (px) and clamps it; arrow keys nudge by 16 px (64 px with Shift),
 * Home/End jump to the limits, Enter or a double-click restores the default.
 */
export function Splitter({
  orientation,
  label,
  value,
  min,
  max,
  sizeAt,
  onSize,
  onReset,
  invert = false,
  className = '',
}: {
  /** 'vertical' separates side-by-side panels (drag left/right). */
  orientation: 'vertical' | 'horizontal'
  label: string
  value: number
  min: number
  max: number
  /** Size for a pointer at (clientX, clientY). */
  sizeAt: (x: number, y: number) => number
  onSize: (px: number) => void
  onReset: () => void
  /** Arrow right/down shrinks the panel (it sits right of / below the handle). */
  invert?: boolean
  className?: string
}) {
  const dragging = useRef(false)
  const clamp = (v: number) => Math.round(Math.max(min, Math.min(max, v)))

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    dragging.current = true
    e.currentTarget.dataset.active = ''
    document.body.dataset.resizing = orientation
  }
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (dragging.current) onSize(clamp(sizeAt(e.clientX, e.clientY)))
  }
  const up = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return
    dragging.current = false
    e.currentTarget.releasePointerCapture(e.pointerId)
    delete e.currentTarget.dataset.active
    delete document.body.dataset.resizing
  }
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 64 : 16
    const keys: Record<string, number> = orientation === 'vertical' ? { ArrowLeft: -1, ArrowRight: 1 } : { ArrowUp: -1, ArrowDown: 1 }
    const dir = keys[e.key]
    if (dir) onSize(clamp(value + dir * step * (invert ? -1 : 1)))
    else if (e.key === 'Home') onSize(min)
    else if (e.key === 'End') onSize(max)
    else if (e.key === 'Enter') onReset()
    else return
    e.preventDefault()
  }

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={orientation}
      aria-valuenow={Math.round(value)}
      aria-valuemin={Math.round(min)}
      aria-valuemax={Math.round(max)}
      title={`${label} · drag, or double-click to reset`}
      className={`splitter splitter--${orientation} ${className}`}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onDoubleClick={onReset}
      onKeyDown={key}
    />
  )
}
