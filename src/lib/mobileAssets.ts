/**
 * Phone attachments live in the user's SAF folder, not in the desktop
 * service. Markdown therefore cannot point `<img>` at `/raw`: that endpoint
 * only exists on the computer. This module reads the real bytes through the
 * native vault bridge and hands the WebView a blob URL instead, which works
 * offline and never touches the other device's vault.
 */
import { bridge } from '../native/platform'

const MAX_CACHE = 18
const cache = new Map<string, string>()
const pending = new Map<string, Promise<string | null>>()

const EXT_TYPE: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  avif: 'image/avif',
}

export function hasMobileAssetFs(): boolean {
  return bridge.kind === 'android' && Boolean(bridge.vaultFs?.readBinary)
}

function mimeOf(buf: ArrayBuffer, path: string): string {
  const b = new Uint8Array(buf)
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif'
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46
    && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp'
  const head = new TextDecoder().decode(b.subarray(0, 256)).trimStart()
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'image/svg+xml'
  const ext = (path.split('.').pop() || '').toLowerCase()
  return EXT_TYPE[ext] || 'application/octet-stream'
}

function candidates(path: string): string[] {
  const raw = String(path || '').replace(/^\/+/, '')
  let decoded = raw
  try { decoded = decodeURIComponent(raw) } catch { /* literal %xx in the name */ }
  return raw === decoded ? [raw] : [raw, decoded]
}

function remember(key: string, url: string) {
  cache.set(key, url)
  while (cache.size > MAX_CACHE) {
    const oldest = cache.keys().next().value as string | undefined
    if (oldest === undefined) break
    const stale = cache.get(oldest)
    cache.delete(oldest)
    if (stale) { try { URL.revokeObjectURL(stale) } catch { /* already gone */ } }
  }
}

/** Resolve a vault-relative attachment path to a blob URL, or null. */
export async function mobileAssetUrl(path: string): Promise<string | null> {
  if (!hasMobileAssetFs()) return null
  const key = String(path || '')
  if (!key) return null
  const hit = cache.get(key)
  if (hit) return hit
  const inflight = pending.get(key)
  if (inflight) return inflight

  const task = (async () => {
    for (const candidate of candidates(key)) {
      try {
        const buf = await bridge.vaultFs!.readBinary!(candidate)
        if (!buf || !buf.byteLength) continue
        const url = URL.createObjectURL(new Blob([buf], { type: mimeOf(buf, candidate) }))
        remember(key, url)
        return url
      } catch { /* try the encoded form */ }
    }
    return null
  })().finally(() => { pending.delete(key) })

  pending.set(key, task)
  return task
}
