import { useRef, type ReactNode } from 'react'
import { useFrame } from '@react-three/fiber'
import { Vector3 } from 'three'
import type { FrameState } from './frame'

/**
 * Scene labels are plain DOM elements in one overlay layer, positioned each
 * rendered frame by projecting a world point. This avoids one React root per
 * label (drei <Html>) and keeps labels crisp and themeable.
 */
export interface LabelSpec {
  key: string
  className: string
  content?: ReactNode
  /** World (scene) position for this frame, or null to hide. */
  pos: (f: FrameState) => readonly [number, number, number] | null
  /** Optional per-frame text, written without re-rendering. */
  text?: (f: FrameState) => string
}

export type LabelRegistry = Map<string, HTMLElement>

export function LabelLayer({ specs, registry }: { specs: LabelSpec[]; registry: LabelRegistry }) {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
      {specs.map((s) => (
        <div
          key={s.key}
          ref={(el) => {
            if (el) registry.set(s.key, el)
            else registry.delete(s.key)
          }}
          className={`${s.className} absolute left-0 top-0`}
          style={{ visibility: 'hidden', willChange: 'transform' }}
        >
          {s.content}
        </div>
      ))}
    </div>
  )
}

/** Inside the Canvas: projects every label after the camera has updated. */
export function LabelProjector({ specs, registry, frame }: { specs: LabelSpec[]; registry: LabelRegistry; frame: FrameState }) {
  const v = useRef(new Vector3())
  useFrame(({ camera, size }) => {
    for (const s of specs) {
      const el = registry.get(s.key)
      if (!el) continue
      const p = s.pos(frame)
      if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) {
        el.style.visibility = 'hidden'
        continue
      }
      v.current.set(p[0], p[1], p[2]).project(camera)
      if (v.current.z > 1 || v.current.z < -1) {
        el.style.visibility = 'hidden'
        continue
      }
      const x = ((v.current.x + 1) / 2) * size.width
      const y = ((1 - v.current.y) / 2) * size.height
      el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%)`
      el.style.visibility = 'visible'
      if (s.text) {
        const t = s.text(frame)
        if (el.textContent !== t) el.textContent = t
      }
    }
  })
  return null
}
