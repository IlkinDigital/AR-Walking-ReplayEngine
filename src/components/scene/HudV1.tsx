import { useRef, type ReactNode } from 'react'
import { useLap, usePlayhead, usePlayheadKey } from '../../state/lapContext'
import { useStudio } from '../../state/store'
import { lerpAt } from '../../playback/sampling'
import { stepAt } from '../../data/v1/overlay'
import { LAP_STATUS_LABEL } from '../../data/v1/session'
import { toEulerDeg } from '../../geometry/quat'
import { nearestOnTrack } from '../../geometry/track'
import { nearestOnSegments } from '../../state/lapModelV1'
import { fmtNum } from '../../lib/format'

const YES = (v: number) => (v === 1 ? 'Yes' : v === 0 ? 'No' : 'Unknown')

/**
 * Live readout for a labchase_replay_v1 lap. Discrete states re-render only
 * when they change; continuous values are written straight to the DOM.
 */
export function HudV1() {
  const { model } = useLap()
  const v = model.v1!
  const deviationRef = useStudio((s) => s.deviationRef)
  const useCenterline = deviationRef === 'centerline' && v.centerline !== null
  const refs = {
    pos: useRef<HTMLSpanElement>(null),
    ori: useRef<HTMLSpanElement>(null),
    dist: useRef<HTMLSpanElement>(null),
    cspeed: useRef<HTMLSpanElement>(null),
    dev: useRef<HTMLSpanElement>(null),
    tyaw: useRef<HTMLSpanElement>(null),
  }
  const near = useRef({ x: 0, z: 0, d: 0 })
  const q = useRef([0, 0, 0, 0])

  const key = usePlayheadKey(model, (t, c) => {
    const st = v.t0 + t
    const hold = c.f > 0 && !(c.i + 1 < model.n && v.interpOk[c.i] === 1)
    const en = stepAt(v.overlay.enabled, st)
    return [en, stepAt(v.overlay.active, st), stepAt(v.overlay.flashing, st), en === 1 ? stepAt(v.overlay.config, st) : -1, v.tracking[c.i], hold ? 1 : 0, v.waypoint[c.i], v.returning[c.i]].join('|')
  })
  const [en, go, fl, cfg, tracking, hold, wp, returning] = key.split('|').map(Number) as number[]

  usePlayhead(model, (_t, c0) => {
    const c = c0.f > 0 && !(c0.i + 1 < model.n && v.interpOk[c0.i] === 1) ? { i: c0.i, f: 0 } : c0
    const x = lerpAt(model.x, c), y = lerpAt(model.y, c), z = lerpAt(model.z, c)
    if (refs.pos.current) refs.pos.current.textContent = `${fmtNum(x, 2)}, ${fmtNum(y, 2)}, ${fmtNum(z, 2)}`
    if (refs.ori.current) {
      const quat = model.quaternion
      if (quat) {
        for (let k = 0; k < 4; k++) q.current[k] = quat[c.i * 4 + k]!
        const e = toEulerDeg(q.current)
        refs.ori.current.textContent = Number.isFinite(e.yaw) ? `${fmtNum(e.yaw, 0)}°, ${fmtNum(e.pitch, 0)}°, ${fmtNum(e.roll, 0)}°` : '—'
      } else refs.ori.current.textContent = '—'
    }
    if (refs.dist.current) refs.dist.current.textContent = fmtNum(lerpAt(model.distance!, c), 2)
    if (refs.cspeed.current) refs.cspeed.current.textContent = fmtNum(v.capsuleSpeed[c.i]!, 2)
    if (refs.tyaw.current) refs.tyaw.current.textContent = `${fmtNum(v.targetYaw[c.i]!, 0)}°, ${fmtNum(v.targetPitch[c.i]!, 0)}°`
    if (refs.dev.current) {
      let d = Number.NaN
      if (v.tracking[c.i] !== 1 && Number.isFinite(x)) {
        if (useCenterline) d = nearestOnSegments(v.centerline!.segs, x, z)
        else if (model.track) d = nearestOnTrack(model.track.corners, x, z, near.current).d
      }
      refs.dev.current.textContent = fmtNum(d, 2)
    }
  })

  const config = cfg >= 0 ? v.configs[cfg]! : null
  const lapLabel = v.lap.lapId === 0 ? 'Pre-lap (lap_id 0)' : `Lap ${v.lap.lapId}`
  return (
    <div className="scroll-thin pointer-events-auto max-h-full w-[min(312px,calc(100vw-1.5rem))] overflow-y-auto rounded-[2px] border border-edge bg-hud p-2 sm:p-3">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[13px] font-semibold text-ink-strong">{lapLabel}</span>
        <span className="text-[11px] text-ink-3">{LAP_STATUS_LABEL[v.lap.status]}</span>
      </div>
      <div className={`mt-1.5 rounded-[2px] px-2 py-1.5 ${en === 1 ? 'bg-overlay/15' : 'bg-surface-2'}`} role="status" aria-live="polite">
        <p className={`text-[12.5px] font-semibold num ${en === 1 ? 'text-overlay' : 'text-ink-2'}`}>
          {config ? (
            <>
              {config.fov !== null ? `${config.fov}°` : 'FOV ?'} | {config.orientation ?? config.aspectRaw} | {config.eye || '?'} | {config.screen || '?'}
            </>
          ) : en === 1 ? (
            'Configuration not recorded'
          ) : (
            'No overlay'
          )}
        </p>
        <dl className="mt-1 grid grid-cols-[1fr_auto] gap-x-3 text-[12px]">
          <dt className="text-ink-3">Overlay enabled</dt>
          <dd className={en === 1 ? 'font-semibold text-overlay' : ''}>{YES(en)}</dd>
          <dt className="text-ink-3">GameObject active</dt>
          <dd className={go === 1 ? 'font-semibold text-overlay' : ''}>{YES(go)}</dd>
          <dt className="text-ink-3">Flashing</dt>
          <dd>{YES(fl)}</dd>
        </dl>
        {config && config.orientation && config.aspectRaw && config.orientation !== config.aspectRaw && <p className="mt-1 text-[10.5px] text-ink-3">Aspect recorded as “{config.aspectRaw}”{config.periodS !== null ? ` · flash period ${config.periodS} s` : ''}</p>}
      </div>
      <p className="mt-1 hidden px-0.5 text-[10.5px] text-ink-3 sm:block">{v.overlay.source === 'events' ? 'Recorded events · Unity GameObject state, not photon onset' : 'Sample snapshots only (no events.csv) · sample resolution'}</p>

      <dl className="mt-2 hidden grid-cols-[auto_1fr_auto] items-baseline gap-x-2 gap-y-1 text-[12px] sm:grid">
        <Row k="Head x, y, z" tag={<span className="tag tag--recorded">recorded</span>}>
          <span ref={refs.pos}>—</span>
        </Row>
        <Row k="Yaw, pitch, roll" tag={<span className="tag tag--computed">derived</span>} title="Euler angles of the recorded head quaternion, Unity convention, Corner0 frame. Pitch + = looking down.">
          <span ref={refs.ori}>—</span>
        </Row>
        <Row k="Tracking" tag={<span className="tag tag--recorded">recorded</span>}>
          <span className={tracking === 1 ? 'font-semibold text-danger' : ''}>{tracking === 0 ? 'tracked' : tracking === 1 ? 'NOT tracked' : 'unknown'}</span>
        </Row>
        <Row k="To capsule" tag={<span className="tag tag--recorded" style={{ color: 'var(--target)' }}>recorded</span>}>
          <span ref={refs.dist}>—</span> m
        </Row>
        <Row k="Capsule speed" tag={<span className="tag tag--recorded" style={{ color: 'var(--target)' }}>recorded</span>} title="capsule_measured_speed_mps">
          <span ref={refs.cspeed}>—</span> m/s
        </Row>
        <Row k="Waypoint" tag={<span className="tag tag--recorded" style={{ color: 'var(--target)' }}>recorded</span>} title="capsule_waypoint_index; -1 = returning to the offset start">
          {wp === -1 || returning === 1 ? 'returning to start' : Number.isFinite(wp) ? `${model.track?.cornerNames?.[wp] ?? `#${wp}`}` : '—'}
        </Row>
        <Row k="Target angle" tag={<span className="tag tag--recorded">recorded</span>} title="target_relative_yaw_deg, target_relative_pitch_deg (+ = below). Relative to headset-forward; not head orientation.">
          <span ref={refs.tyaw}>—</span>
        </Row>
        <Row k={useCenterline ? 'To centerline' : 'To route'} tag={<span className="tag tag--computed">computed</span>} title={useCenterline ? 'Horizontal distance to the reconstructed walking centerline' : 'Horizontal distance to the capsule waypoint route — not necessarily lane deviation'}>
          <span ref={refs.dev} className="font-semibold text-deviation">—</span> m
        </Row>
      </dl>
      {hold === 1 && <p className="mt-2 text-[11px] text-warn">Sample gap or untracked sample: pose held at the last sample, not interpolated.</p>}
      <p className="mt-1.5 hidden text-[10.5px] text-ink-3 sm:block">Corner0-relative metres · body and gait illustrative</p>
    </div>
  )
}

function Row({ k, tag, title, children }: { k: string; tag: ReactNode; title?: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-ink-3" title={title}>
        {k}
      </dt>
      <dd className="text-right num">{children}</dd>
      <dd>{tag}</dd>
    </>
  )
}
