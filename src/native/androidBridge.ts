/**
 * Android (Capacitor) implementation of the platform bridge.
 *
 * The renderer contract lives in ./platform.ts and was written for a
 * `window.lumenAndroid` object. On a real device we fulfil it with two local
 * Capacitor plugins instead of a JS-injected global, so both shells keep the
 * exact same business logic (src/lib/mobileVault.ts, syncEngine.ts, vcsStore.ts).
 *
 * Nothing here runs on desktop: Capacitor.isNativePlatform() is false in
 * Electron and in a plain browser, so the desktop bridge is untouched.
 */
import { Capacitor, registerPlugin } from '@capacitor/core'
import type { NativeFileBridge, VaultFs } from './platform'

type VaultEntry = { path: string; size: number; mtime: number }

interface LumenVaultPlugin {
  getVault(): Promise<{ vault: string; configured: boolean }>
  chooseVault(): Promise<{ vault: string; configured: boolean } | void>
  listFiles(): Promise<{ files: VaultEntry[] }>
  listNotes(): Promise<{ files: VaultEntry[] }>
  readFile(o: { path: string }): Promise<{ content: string }>
  writeFile(o: { path: string; content: string }): Promise<void>
  mkdir(o: { path: string }): Promise<void>
  removeFile(o: { path: string }): Promise<void>
  getVaultPath(): Promise<{ path: string }>
  readBinary(o: { path: string }): Promise<{ base64: string }>
  writeBinary(o: { path: string; base64: string }): Promise<void>
  removeBinary(o: { path: string }): Promise<void>
  readClipboard(): Promise<{ text: string }>
  setStatusBarStyle(o: { dark: boolean }): Promise<void>
}
export interface LumenScanPlugin {
  scanQr(): Promise<{ text: string } | void>
}

export const LumenVault = registerPlugin<LumenVaultPlugin>('LumenVault')
export const LumenScan = registerPlugin<LumenScanPlugin>('LumenScan')

export const isAndroidNative = () =>
  Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android'

/**
 * Open a link OUTSIDE the WebView. A markdown `<a target="_blank">` tapped in
 * Capacitor either does nothing or navigates the app's own WebView to the site,
 * which strands the user with no way back. Handing the URL to the OS browser
 * keeps the app's route and vault state intact.
 */
export async function openExternalUrl(url: string): Promise<boolean> {
  try {
    const u = new URL(String(url))
    if (!['http:', 'https:', 'mailto:'].includes(u.protocol)) return false
  } catch { return false }
  if (typeof window === 'undefined') return false
  // Capacitor's WebView client intercepts the reserved `_system` target and
  // hands the URL to Android ACTION_VIEW (the OS browser). A plain `_blank`
  // would instead navigate the app's own WebView and strand the user.
  // On desktop / plain browser `_system` is not special, so fall back to a
  // normal new tab there.
  window.open(url, isAndroidNative() ? '_system' : '_blank', 'noopener,noreferrer')
  return true
}

/** Best-effort real storage path of the SAF vault, for the exported log.
 *  Empty when the provider has no real path (cloud / download provider). */
export const androidVaultPath = async (): Promise<string> => {
  if (!isAndroidNative()) return ''
  try { return (await LumenVault.getVaultPath()).path || '' }
  catch { return '' }
}

/** WebView clipboard permissions are unreliable; the native plugin reads it. */
export const readAndroidClipboard = async (): Promise<string> => {
  const { text } = await LumenVault.readClipboard()
  return typeof text === 'string' ? text : ''
}

/** Match the system status-bar colours / icon contrast to the app theme. */
export const setAndroidStatusBarStyle = async (dark: boolean): Promise<void> => {
  if (!isAndroidNative()) return
  try { await LumenVault.setStatusBarStyle({ dark }) } catch { /* older shell */ }
}

/** SAF tree not picked yet (or its persistable grant was revoked). */
export const androidVaultConfigured = async (): Promise<boolean> => {
  try { return Boolean((await LumenVault.getVault()).configured) }
  catch { return false }
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < bytes.length; i += 8192) {
    s += String.fromCharCode(...Array.from(bytes.subarray(i, i + 8192)))
  }
  return btoa(s)
}

function fromBase64(b64: string): ArrayBuffer {
  const bin = atob(b64 || '')
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out.buffer
}

/**
 * SAF walks are the expensive part of a phone cold start. bootstrapMirror()
 * and refreshTree() both ask for the same note list within a few hundred ms,
 * so keep the result briefly and dedupe concurrent calls. Every local write
 * invalidates it, which keeps the tree fresh after create/rename/delete.
 */
let notesCache: { at: number; data: VaultEntry[] } | null = null
let notesPending: Promise<VaultEntry[]> | null = null
let notesGen = 0
const NOTES_TTL = 8000

function invalidateNotes() {
  notesGen++
  notesCache = null
}

async function listNotesCached(): Promise<VaultEntry[]> {
  const now = Date.now()
  if (notesCache && now - notesCache.at < NOTES_TTL) return notesCache.data
  if (notesPending) return notesPending
  const gen = notesGen
  notesPending = LumenVault.listNotes()
    .then((r) => {
      const data = (r.files || []).map((f) => ({
        path: f.path, size: Number(f.size || 0), mtime: Number(f.mtime || 0),
      }))
      if (gen === notesGen) notesCache = { at: Date.now(), data }
      return data
    })
    .finally(() => { notesPending = null })
  return notesPending
}

const androidVaultFs: VaultFs = {
  listFiles: async () => {
    const { files } = await LumenVault.listFiles()
    return (files || []).map((f) => ({
      path: f.path, size: Number(f.size || 0), mtime: Number(f.mtime || 0),
    }))
  },
  listNotes: listNotesCached,
  readFile: async (path) => (await LumenVault.readFile({ path })).content,
  writeFile: async (path, content) => {
    await LumenVault.writeFile({ path, content })
    invalidateNotes()
  },
  mkdir: async (path) => {
    await LumenVault.mkdir({ path })
  },
  removeFile: async (path) => {
    await LumenVault.removeFile({ path })
    invalidateNotes()
  },
  readBinary: async (path) => fromBase64((await LumenVault.readBinary({ path })).base64),
  writeBinary: async (path, data) => {
    await LumenVault.writeBinary({ path, base64: toBase64(data) })
    invalidateNotes()
  },
  removeBinary: async (path) => {
    await LumenVault.removeBinary({ path })
    invalidateNotes()
  },
}

const vaultListeners = new Set<(vault: string) => void>()

export function androidBridge(): NativeFileBridge {
  return {
    kind: 'android',
    label: androidDeviceName(),
    localAuthority: true,
    getVault: async () => (await LumenVault.getVault()).vault,
    chooseVault: async () => {
      const r = await LumenVault.chooseVault()
      const vault = r && r.vault ? r.vault : null
      // A different tree invalidates the cached note list even when both
      // folders happen to contain files with the same names.
      if (vault) { invalidateNotes(); for (const cb of [...vaultListeners]) cb(vault) }
      return vault
    },
    onVaultChanged: (cb) => {
      vaultListeners.add(cb)
      return () => { vaultListeners.delete(cb) }
    },
    vaultFs: androidVaultFs,
  }
}

/** Parse the desktop QR / copied link: `http://192.168.1.10:18740/?pair=TOKEN`.
 *  也接受纯地址（`192.168.1.10:18740`、`192.168.1.10`），端口缺省 18740——
 *  用户手抄地址时几乎不会带 http://。 */
export function parsePairLink(raw: string): { base: string; token: string } {
  const text = String(raw || '').trim()
  if (!text) throw new Error('请粘贴配对链接或电脑端地址')
  const bare = !/^[a-z][a-z0-9+.-]*:\/\//i.test(text)
  const withScheme = bare ? `http://${text}` : text
  let u: URL
  try { u = new URL(withScheme) } catch { throw new Error('地址格式不正确，例如 192.168.1.10:18740') }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('只支持 http / https 链接')
  if (!u.hostname) throw new Error('地址缺少主机地址')
  // 只有手抄裸地址才补默认端口；显式带 scheme 的完整链接按原样使用。
  return { base: bare && !u.port ? `${u.protocol}//${u.hostname}:18740` : u.origin,
    token: u.searchParams.get('pair') || '' }
}

/** 手机型号：Android 的 UA 一般带 “; Pixel 8 Pro Build/…”，取不到就退回「手机」。
 *  以前配对名直接是字面量「手机」，同一台电脑上两台手机分不出来。 */
export function androidDeviceName(): string {
  try {
    const ua = navigator.userAgent || ''
    const m = ua.match(/Android[^;]*;\s*([^;)]+?)(?:\s+Build[/:]|\s*\))/i)
    const model = (m?.[1] || '').replace(/\s+/g, ' ').trim()
    if (model && !/^(wv|mobile|tablet)$/i.test(model)) return model.slice(0, 40)
  } catch { /* fall through */ }
  return '手机'
}
