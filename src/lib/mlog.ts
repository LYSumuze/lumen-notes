/**
 * Small in-memory ring log for the phone.
 *
 * The desktop service writes its own log files; a phone has none, and the
 * 「导出日志」 button used to POST to the computer — useless whenever the two
 * are not on the same LAN, which is exactly when a report is wanted. This ring
 * is what that button now dumps into the vault as a .log file.
 *
 * Deliberately tiny: no timers, no async, no persistence. It only has to carry
 * the last few minutes of user-visible events plus the global error hooks.
 */
const MAX = 240

interface Line { t: number; tag: string; msg: string }

const ring: Line[] = []

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0')
}

function stamp(t: number): string {
  const d = new Date(t)
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} `
    + `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
}

export function mlog(tag: string, msg: string): void {
  if (ring.length >= MAX) ring.shift()
  ring.push({ t: Date.now(), tag, msg })
}

/** Newest last, so the tail of the file is the most recent state. */
export function logLines(limit = MAX): string[] {
  return ring.slice(-limit).map((l) => `${stamp(l.t)} [${l.tag}] ${l.msg}`)
}

let installed = false

/** Global safety net: an uncaught error is exactly what a report must contain. */
export function installLogCapture(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  window.addEventListener('error', (e) => {
    const where = e.filename ? ` @ ${e.filename.split('/').pop()}:${e.lineno}` : ''
    mlog('error', `${e.message || 'script error'}${where}`)
  })
  window.addEventListener('unhandledrejection', (e) => {
    const r = (e as PromiseRejectionEvent).reason
    mlog('reject', r instanceof Error ? `${r.name}: ${r.message}` : String(r))
  })
}
