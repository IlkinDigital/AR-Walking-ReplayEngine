/** Lap time as m:ss.cc (or ss.cc s for short spans). */
export function fmtLapTime(s: number, withMinutes = true): string {
  if (!Number.isFinite(s)) return '—'
  const sign = s < 0 ? '−' : ''
  const a = Math.abs(s)
  if (!withMinutes) return `${sign}${a.toFixed(2)}`
  const m = Math.floor(a / 60)
  const sec = a - m * 60
  return `${sign}${m}:${sec.toFixed(2).padStart(5, '0')}`
}

export function fmtNum(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—'
  return v.toFixed(digits).replace('-', '−')
}

export function fmtSigned(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return '—'
  return (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v).toFixed(digits)
}

export function fmtDuration(s: number): string {
  if (!Number.isFinite(s)) return '—'
  if (s < 60) return `${s.toFixed(1)} s`
  const m = Math.floor(s / 60)
  return `${m} min ${(s - m * 60).toFixed(0).padStart(2, '0')} s`
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}


export function download(name: string, data: string | Blob, type = 'text/plain') {
  const blob = typeof data === 'string' ? new Blob([data], { type }) : data
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
