/**
 * The single playback clock shared by the scene, charts, timeline and
 * readouts. Time lives in a plain mutable field; per-frame consumers subscribe
 * imperatively. React only re-renders on coarse transport changes
 * (play/pause, rate, duration) through useSyncExternalStore.
 *
 * When the 3D canvas is mounted it registers a driver: the canvas advances the
 * clock at the start of each rendered frame, so the scene and the DOM listeners
 * see the same time in the same frame. Without a driver (e.g. WebGL missing)
 * the controller runs its own requestAnimationFrame loop.
 */

export const SPEEDS = [0.25, 0.5, 1, 2, 4] as const
export type Speed = (typeof SPEEDS)[number]

export interface TransportSnapshot {
  playing: boolean
  rate: Speed
  duration: number
  /** Increments whenever the loaded lap changes. */
  epoch: number
}

type TimeListener = (t: number) => void

export interface FrameDriver {
  requestFrame(): void
}

export class PlaybackController {
  private _time = 0
  private lastNow: number | null = null
  private raf = 0
  private driver: FrameDriver | null = null
  private timeListeners = new Set<TimeListener>()
  private stateListeners = new Set<() => void>()
  private snap: TransportSnapshot = { playing: false, rate: 1, duration: 0, epoch: 0 }

  get time() {
    return this._time
  }
  get playing() {
    return this.snap.playing
  }
  get duration() {
    return this.snap.duration
  }
  get rate() {
    return this.snap.rate
  }

  getSnapshot = (): TransportSnapshot => this.snap
  subscribeState = (fn: () => void) => {
    this.stateListeners.add(fn)
    return () => void this.stateListeners.delete(fn)
  }
  /** Called with the new time on every change (each played frame, each seek). */
  subscribeTime(fn: TimeListener) {
    this.timeListeners.add(fn)
    return () => void this.timeListeners.delete(fn)
  }

  private setSnap(patch: Partial<TransportSnapshot>) {
    this.snap = { ...this.snap, ...patch }
    this.stateListeners.forEach((l) => l())
  }
  private emitTime() {
    const t = this._time
    this.timeListeners.forEach((l) => l(t))
  }

  load(duration: number) {
    this.pause()
    this._time = 0
    this.setSnap({ duration: Math.max(0, duration), epoch: this.snap.epoch + 1 })
    this.emitTime()
  }

  seek(t: number) {
    const clamped = Math.min(this.snap.duration, Math.max(0, Number.isFinite(t) ? t : 0))
    this._time = clamped
    this.lastNow = null
    this.emitTime()
    this.driver?.requestFrame()
  }

  play() {
    if (this.snap.playing || this.snap.duration <= 0) return
    if (this._time >= this.snap.duration - 1e-6) this._time = 0
    this.lastNow = null
    this.setSnap({ playing: true })
    this.kick()
  }

  pause() {
    if (!this.snap.playing) return
    this.setSnap({ playing: false })
    this.cancelLoop()
  }

  toggle() {
    if (this.snap.playing) this.pause()
    else this.play()
  }

  setRate(rate: Speed) {
    this.lastNow = null
    this.setSnap({ rate })
  }

  /** Advance by wall-clock time; called by the canvas driver or the fallback loop. */
  advance(now: number) {
    if (!this.snap.playing) return
    if (this.lastNow === null) {
      this.lastNow = now
      return
    }
    // Clamp long stalls (tab hidden, breakpoint) so playback never jumps.
    const dt = Math.min(0.1, Math.max(0, (now - this.lastNow) / 1000))
    this.lastNow = now
    let t = this._time + dt * this.snap.rate
    if (t >= this.snap.duration) {
      t = this.snap.duration
      this._time = t
      this.emitTime()
      this.pause()
      return
    }
    this._time = t
    this.emitTime()
  }

  setDriver(driver: FrameDriver | null) {
    this.driver = driver
    if (this.snap.playing) this.kick()
  }

  private kick() {
    if (this.driver) {
      this.cancelLoop()
      this.driver.requestFrame()
      return
    }
    const loop = (now: number) => {
      if (!this.snap.playing || this.driver) return
      this.advance(now)
      this.raf = requestAnimationFrame(loop)
    }
    this.cancelLoop()
    this.raf = requestAnimationFrame(loop)
  }

  private cancelLoop() {
    if (this.raf) cancelAnimationFrame(this.raf)
    this.raf = 0
  }
}

export const playback = new PlaybackController()

/** Hover preview time from the charts (lap seconds) — shown as a ghost, never moves the clock. */
class HoverChannel {
  value: number | null = null
  private listeners = new Set<(v: number | null) => void>()
  set(v: number | null) {
    if (v === this.value) return
    this.value = v
    this.listeners.forEach((l) => l(v))
  }
  subscribe(fn: (v: number | null) => void) {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }
}
export const hover = new HoverChannel()
