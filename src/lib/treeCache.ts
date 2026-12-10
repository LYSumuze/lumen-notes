/**
 * Cold-start snapshot of the phone's note list.
 *
 * The notes tab can only show rows once the native SAF walk returns, and on a
 * real vault that is a directory-by-directory ContentResolver round trip. A
 * cached path list lets the first frame paint the list we saw last time and
 * then reconcile silently when the fresh listing lands — the list never waits
 * on the walk, and a stale row simply disappears a moment later.
 *
 * Paths only (no bodies): a few thousand notes stay inside the localStorage
 * quota, and nothing here is authoritative — disk is still the source of truth.
 */
const KEY = 'lumen.treeCache'
/** Guard against a pathological vault blowing the 5 MB localStorage quota. */
const MAX_PATHS = 8000

export function readTreeCache(): string[] | null {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return null
    const paths = parsed.filter((p): p is string => typeof p === 'string' && p.length > 0)
    return paths.length ? paths : null
  } catch {
    return null
  }
}

export function writeTreeCache(paths: string[]): void {
  try {
    const trimmed = paths.length > MAX_PATHS ? paths.slice(0, MAX_PATHS) : paths
    localStorage.setItem(KEY, JSON.stringify(trimmed))
  } catch {
    /* quota exceeded / private mode: the cache is an optimisation only */
  }
}

/** A different vault must never inherit the previous one's rows. */
export function clearTreeCache(): void {
  try { localStorage.removeItem(KEY) } catch { /* ignore */ }
}
