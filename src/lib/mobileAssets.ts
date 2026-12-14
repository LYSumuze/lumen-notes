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
/** 每次 invalidate 递增；在途读取任务据此判断自己读的是不是过期字节。 */
let generation = 0

/**
 * 同名附件被覆盖后必须调用，否则缓存的旧 blob URL 会一直显示旧图
 * （key 只有路径，同名覆盖后不会自动刷新，只有重启或超过 18 张淘汰才变）。
 * 不传 path 则清空全部缓存。
 */
export function invalidateMobileAsset(path?: string) {
  generation++
  const revoke = (url: string) => { try { URL.revokeObjectURL(url) } catch { /* already gone */ } }
  if (!path) {
    for (const url of cache.values()) revoke(url)
    cache.clear()
    pending.clear()
    return
  }
  const key = String(path)
  const stale = cache.get(key)
  if (stale) { cache.delete(key); revoke(stale) }
  pending.delete(key)
}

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
export async function mobileAssetUrl(path: string, retry = 0): Promise<string | null> {
  if (!hasMobileAssetFs()) return null
  const key = String(path || '')
  if (!key) return null
  const hit = cache.get(key)
  if (hit) return hit
  const inflight = pending.get(key)
  if (inflight) return inflight

  const gen = generation
  const task = (async () => {
    for (const candidate of candidates(key)) {
      try {
        const buf = await bridge.vaultFs!.readBinary!(candidate)
        if (!buf || !buf.byteLength) continue
        const url = URL.createObjectURL(new Blob([buf], { type: mimeOf(buf, candidate) }))
        if (gen !== generation) {
          // 读取期间该附件被覆盖：丢弃旧字节，清掉在途登记后重新读一次。
          // 必须清 pending，否则递归会命中自己造成循环等待。
          try { URL.revokeObjectURL(url) } catch { /* already gone */ }
          pending.delete(key)
          return retry < 2 ? mobileAssetUrl(key, retry + 1) : null
        }
        remember(key, url)
        return url
      } catch { /* try the encoded form */ }
    }
    return null
  })().finally(() => { pending.delete(key) })

  pending.set(key, task)
  return task
}
