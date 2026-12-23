/**
 * Platform bridge contract.
 *
 * The product is a desktop app (Electron) and a phone app (Capacitor/Android).
 * There is no browser product: a plain browser session shows an "use the app"
 * screen instead of the editor. The browser is only the rendering engine that
 * both native shells load — the same static dist/ bundle, no Node APIs.
 *
 * Every device owns a LOCAL VAULT: a folder the user picks once on first run.
 * Saving writes the real .md in that folder. The desktop shell does this via
 * its embedded Node service; Android will implement `vaultFs` with SAF
 * (ACTION_OPEN_DOCUMENT_TREE + takePersistableUriPermission). iOS, when the
 * day comes, uses UIDocumentPickerViewController + security-scoped bookmark.
 *
 * The CLOUD VAULT is a separate concept: it lives in the desktop vault and
 * only exists so two devices can exchange edits over the LAN. Neither the
 * local nor the cloud vault depends on any external server.
 */
import { isAndroidNative, androidBridge as makeAndroidBridge, androidDeviceName, openExternalUrl } from './androidBridge'

export type PlatformKind = 'web' | 'desktop' | 'android' | 'ios'

/** Optional native filesystem operations for a device-local vault folder. */
export interface VaultFs {
  /** Full tree, including .lumen-vcs / .lumen-history and img/. */
  listFiles: () => Promise<{ path: string; size?: number; mtime?: number }[]>
  /** Notes only, dot directories and the root img/ subtree skipped.
   *  Android implements this with one cursor per directory; the JS layer
   *  caches it briefly so boot does not walk the SAF tree twice. */
  listNotes?: () => Promise<{ path: string; size?: number; mtime?: number }[]>
  readFile: (path: string) => Promise<string>
  writeFile: (path: string, content: string) => Promise<void>
  /** Create a folder (and missing parents). Android SAF needs an explicit mkdir
   *  because empty folders do not appear in the note walk. */
  mkdir?: (path: string) => Promise<void>
  removeFile: (path: string) => Promise<void>
  /** Binary attachments in img/; Android's SAF layer must implement these. */
  readBinary?: (path: string) => Promise<ArrayBuffer>
  writeBinary?: (path: string, data: ArrayBuffer) => Promise<void>
  removeBinary?: (path: string) => Promise<void>
}

/** A folder the user has used as a notes vault. */
export interface VaultEntry {
  path: string
  name: string
  /** 0 = inherited from the config, never explicitly opened from the list. */
  lastUsedAt: number
}

export interface NativeFileBridge {
  kind: PlatformKind
  label: string
  /** true = Ctrl+S writes the .md in the folder the user picked. */
  localAuthority: boolean
  /** Absolute path (desktop) or a displayable URI (mobile). */
  getVault: () => Promise<string>
  /** Native folder picker; null when the user cancels. */
  chooseVault: () => Promise<string | null>
  /** Desktop only: folders the user has used, read from userData. */
  listVaults?: () => Promise<VaultEntry[]>
  /** Desktop only: switch to one of those folders. */
  selectVault?: (path: string) => Promise<string | null>
  /** Desktop only: pick/新建 a folder and switch to it; null when cancelled. */
  createVault?: () => Promise<string | null>
  /** Desktop only: accept the vault the shell already resolved, persisting it
   *  as configured so the first-run overlay does not reappear next launch. */
  acceptVault?: () => Promise<unknown>
  /** Subscribe to runtime vault switches fired by the native menu/plugin. */
  onVaultChanged: (cb: (vault: string) => void) => () => void
  /** Open the folder in the OS file manager, when the platform supports it. */
  revealVault?: () => Promise<unknown>
  /** Desktop only: reveal an exported diagnostic report in the file manager. */
  revealPath?: (p: string) => Promise<unknown>
  /** Open an external link in the system browser (http(s) / mailto). */
  openExternal?: (url: string) => Promise<unknown>
  /** 桌面端：把当前生效主题同步给主进程，避免下次启动原生底色闪黑。 */
  syncTheme?: (theme: 'light' | 'dark') => Promise<unknown>
  /** Fresh install with no configured vault yet: Welcome starts on the picker step. */
  isFirstRun?: boolean
  /** Uninstall + keep personal data + reinstall: reopen the start page while
   *  keeping the existing vault, recents, drafts and last opened note. */
  showWelcomeOnLaunch?: boolean
  /** Native vault filesystem; absent on desktop (the local Node service owns it). */
  vaultFs?: VaultFs
  /** Subscribe to native-menu command dispatch (desktop only). */
  onCommand?: (cb: (id: string) => void) => () => void
  /** Subscribe to OS file-open events (.md from double-click), desktop only. */
  onOpenPath?: (cb: (path: string) => void) => () => void
  /** 主进程在用户点关闭时询问渲染层如何处理（桌面端）。 */
  onAskClose?: (cb: () => void) => () => void
  /** 主进程在 ⌘Q 时询问渲染层：只做未保存检查。 */
  onAskQuit?: (cb: () => void) => () => void
  /** 主进程在 ⌘W 时询问渲染层：只做未保存检查（只关窗口，不托盘/退出）。 */
  onAskCloseWindow?: (cb: () => void) => () => void
  /** 告诉主进程关闭意图：tray=最小化到托盘，quit=退出，cancel=撤销关闭。 */
  resolveClose?: (action: 'tray' | 'quit' | 'cancel') => Promise<unknown>
  /** 告诉主进程 ⌘W 答复：无参=通过并隐藏窗口，'cancel'=撤销询问、窗口保持原样。 */
  resolveCloseWindow?: (action?: 'cancel') => Promise<unknown>
  /** 真实 process.platform（桌面端）；UI 不再从 userAgent 猜操作系统。 */
  osPlatform?: string
  /** 托盘图标是否真的可见（不是仅构造了 Tray 对象）。 */
  hasTray?: boolean
}

interface DesktopBridge {
  isDesktop: true
  isFirstRun: boolean
  showWelcomeOnLaunch?: boolean
  getVault: () => Promise<string>
  getOrigin: () => Promise<string>
  chooseVault: () => Promise<string | null>
  listVaults: () => Promise<VaultEntry[]>
  selectVault: (p: string) => Promise<string | null>
  createVault: () => Promise<string | null>
  acceptVault: () => Promise<unknown>
  revealVault: () => Promise<unknown>
  revealPath: (p: string) => Promise<unknown>
  openExternal?: (url: string) => Promise<unknown>
  syncTheme?: (theme: 'light' | 'dark') => Promise<unknown>
  onVaultChanged: (cb: (vault: string) => void) => () => void
  onCommand?: (cb: (id: string) => void) => () => void
  onOpenPath?: (cb: (path: string) => void) => () => void
  onAskClose?: (cb: () => void) => () => void
  onAskQuit?: (cb: () => void) => () => void
  onAskCloseWindow?: (cb: () => void) => () => void
  resolveClose?: (action: 'tray' | 'quit' | 'cancel') => Promise<unknown>
  resolveCloseWindow?: (action?: 'cancel') => Promise<unknown>
  osPlatform?: string
  /** 主机名（主进程 os.hostname()）——配对与设备列表显示它。 */
  deviceName?: string
  hasTray?: boolean
}

/** Injected by the Android Capacitor plugin (stage 2). */
interface AndroidBridge {
  isAndroid: true
  getVault: () => Promise<string>
  chooseVault: () => Promise<string | null>
  onVaultChanged: (cb: (vault: string) => void) => () => void
  vaultFs?: VaultFs
}

declare global {
  interface Window {
    lumenDesktop?: DesktopBridge
    lumenAndroid?: AndroidBridge
  }
}

const webBridge: NativeFileBridge = {
  kind: 'web',
  label: '浏览器',
  localAuthority: false,
  getVault: async () => '',
  chooseVault: async () => null,
  onVaultChanged: () => () => {},
  // Plain-browser fallback: a normal new tab is the least surprising behaviour.
  openExternal: async (url) => {
    if (typeof window !== 'undefined') window.open(url, '_blank', 'noopener,noreferrer')
  },
}

function detect(): NativeFileBridge {
  if (typeof window === 'undefined') return webBridge
  const a = window.lumenAndroid
  if (a?.isAndroid) {
    return {
      kind: 'android', label: androidDeviceName(), localAuthority: true,
      getVault: () => a.getVault(),
      chooseVault: () => a.chooseVault(),
      onVaultChanged: (cb) => a.onVaultChanged(cb),
      vaultFs: a.vaultFs,
      openExternal: (url) => openExternalUrl(url),
    }
  }
  // Capacitor shell: the two local plugins implement the same contract.
  if (isAndroidNative()) {
    const b = makeAndroidBridge()
    b.openExternal = (url) => openExternalUrl(url)
    return b
  }
  const d = window.lumenDesktop
  if (!d?.isDesktop) return webBridge
  return {
    kind: 'desktop',
    // 真实主机名而不是字面量「电脑」：两台电脑配对后设备列表里全是「电脑」，
    // 根本分不出谁是谁。主进程通过 additionalArguments 注入。
    label: (d.deviceName || '').trim() || '电脑',
    localAuthority: true,
    isFirstRun: d.isFirstRun,
    showWelcomeOnLaunch: d.showWelcomeOnLaunch,
    getVault: () => d.getVault(),
    chooseVault: () => d.chooseVault(),
    listVaults: () => d.listVaults(),
    selectVault: (p) => d.selectVault(p),
    createVault: () => d.createVault(),
    acceptVault: () => d.acceptVault(),
    onVaultChanged: (cb) => d.onVaultChanged(cb),
    revealVault: () => d.revealVault(),
    revealPath: (p) => d.revealPath?.(p) ?? Promise.resolve(),
    openExternal: (url) => d.openExternal?.(url) ?? openExternalUrl(url),
    syncTheme: (t) => d.syncTheme?.(t) ?? Promise.resolve(),
    onCommand: d.onCommand,
    onOpenPath: d.onOpenPath,
    onAskClose: d.onAskClose,
    onAskQuit: d.onAskQuit,
    onAskCloseWindow: d.onAskCloseWindow,
    resolveClose: (a) => d.resolveClose?.(a) ?? Promise.resolve(),
    resolveCloseWindow: (a) => d.resolveCloseWindow?.(a) ?? Promise.resolve(),
    osPlatform: d.osPlatform,
    hasTray: d.hasTray,
  }
}

export const bridge = detect()
export const isDesktopApp = () => bridge.kind === 'desktop'
export const isNativeApp = () => bridge.localAuthority
export const isWebBrowser = () => bridge.kind === 'web'
export const chooseVault = () => bridge.chooseVault()
/** Desktop only: the vault list shown by 「已有仓库，直接开始」. */
export const listVaults = async (): Promise<VaultEntry[]> => {
  try { return (await bridge.listVaults?.()) || [] } catch { return [] }
}
export const selectVault = (p: string) => bridge.selectVault?.(p) ?? Promise.resolve(null)
export const createVault = () => bridge.createVault?.() ?? Promise.resolve(null)
/** Desktop only: confirm the vault the shell already resolved (Welcome skipped). */
export const acceptVault = () => bridge.acceptVault?.()
/** 主进程在用户点关闭时询问渲染层；返回取消监听的函数。 */
export const onAskClose = (cb: () => void) => bridge.onAskClose?.(cb) ?? (() => {})
/** 主进程在 ⌘Q 时询问渲染层（只做未保存检查）。 */
export const onAskQuit = (cb: () => void) => bridge.onAskQuit?.(cb) ?? (() => {})
/** 主进程在 ⌘W 时询问渲染层（只做未保存检查；只关窗口，不托盘/退出）。 */
export const onAskCloseWindow = (cb: () => void) => bridge.onAskCloseWindow?.(cb) ?? (() => {})
/** 告诉主进程关闭意图。 */
export const resolveClose = (action: 'tray' | 'quit' | 'cancel') => bridge.resolveClose?.(action) ?? Promise.resolve()
/** 告诉主进程 ⌘W 答复：无参=通过并隐藏窗口，'cancel'=撤销询问、窗口保持原样。 */
export const resolveCloseWindow = (action?: 'cancel') => bridge.resolveCloseWindow?.(action) ?? Promise.resolve()
/** 真实操作系统标识；非桌面端返回空串。 */
export const osPlatform = () => bridge.osPlatform || ''
/** Whether the current platform is macOS, from the shell's real process.platform
 *  when available (desktop), falling back to UA for the web preview. */
export const isMacOS = (): boolean => {
  const p = osPlatform()
  if (p) return p === 'darwin'
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
}
/** 托盘图标是否真的可见；非桌面端一律 false。 */
export const hasSystemTray = () => (isDesktopApp() && bridge.hasTray) || false
/** Fresh install: the Welcome overlay should open on its vault-picker step. */
export const isFirstRun = () => bridge.isFirstRun ?? false
/** Keep-data reinstall: show the start page without resetting any user data. */
export const showWelcomeOnLaunch = () => bridge.showWelcomeOnLaunch ?? false
/** Stationary device label used for pairing and cloud chain names. */
export const deviceLabel = () => bridge.label
/** Desktop only: highlight a file in the OS file manager. */
export const revealPath = (p: string) =>
  typeof window === 'undefined' ? Promise.resolve() : (window.lumenDesktop?.revealPath?.(p) ?? Promise.resolve())
/** Open an external http(s)/mailto link in the OS browser, never in-app. */
export const openExternal = (url: string): Promise<unknown> => bridge.openExternal?.(url) ?? openExternalUrl(url)
/** 桌面端：同步生效主题，供下次启动匹配原生窗口底色。 */
export const syncTheme = (theme: 'light' | 'dark'): Promise<unknown> => bridge.syncTheme?.(theme) ?? Promise.resolve()
