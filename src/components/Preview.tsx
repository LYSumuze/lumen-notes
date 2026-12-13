import { useEffect, useState } from 'react'
import type { RefObject, MouseEvent } from 'react'
import { Icon } from './Icons'
import { assetUrl, assetDiskUrl } from '../lib/sync'
import { hasMobileAssetFs, mobileAssetUrl } from '../lib/mobileAssets'
import { openExternal } from '../native/platform'

const BLANK_IMAGE = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

interface Props {
  html: string
  containerRef: RefObject<HTMLDivElement>
  onScroll: () => void
  onTaskToggle: (line: number) => void
  onWiki: (target: string) => void
  onJump: (line: number) => void
  /** When set, the preview pane shows this attachment instead of the note. */
  asset?: string | null
  onCloseAsset?: () => void
}

export function Preview({ html, containerRef, onScroll, onTaskToggle, onWiki, onJump, asset, onCloseAsset }: Props) {
  const [srcIndex, setSrcIndex] = useState(0)
  const [failed, setFailed] = useState(false)
  const [mobileSrc, setMobileSrc] = useState('')
  const mobileAssets = hasMobileAssetFs()
  useEffect(() => { setSrcIndex(0); setFailed(false); setMobileSrc('') }, [asset])

  // Phone: read the attachment bytes from the user's SAF folder. There is no
  // /raw service on Android, so every local image used to 404.
  useEffect(() => {
    if (!asset || !mobileAssets) return
    let alive = true
    void mobileAssetUrl(asset).then((url) => {
      if (!alive) return
      if (url) setMobileSrc(url)
      else setFailed(true)
    })
    return () => { alive = false }
  }, [asset, mobileAssets])

  // Same swap for images embedded in the rendered note. The effect runs when
  // the HTML changes; blob URLs are cached across notes by mobileAssets.
  useEffect(() => {
    if (!mobileAssets) return
    const root = containerRef.current
    if (!root) return
    let alive = true
    const images = Array.from(root.querySelectorAll<HTMLImageElement>('img[data-lumen-asset]'))
    for (const img of images) {
      const path = img.dataset.lumenAsset || ''
      if (!path) continue
      void mobileAssetUrl(path).then((url) => {
        if (!alive) return
        if (url) img.src = url
        else img.dataset.assetMissing = '1'
      })
    }
    return () => { alive = false }
  }, [html, containerRef, mobileAssets, asset])

  const handleClick = (e: MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement
    const checkbox = target.closest('input.task-cb') as HTMLInputElement | null
    if (checkbox) {
      e.preventDefault()
      onTaskToggle(Number(checkbox.dataset.line || 0))
      return
    }
    const wiki = target.closest('.internal-link') as HTMLElement | null
    if (wiki) {
      e.preventDefault()
      onWiki(wiki.dataset.wiki || '')
      return
    }
    // Links must never navigate the host WebView: in Capacitor a tapped
    // <a target="_blank"> either does nothing or replaces the app page with
    // the external site, stranding the user with no way back. Intercept every
    // anchor and route it explicitly.
    const anchor = target.closest('a') as HTMLAnchorElement | null
    if (anchor) {
      e.preventDefault()
      const href = anchor.getAttribute('href') || ''
      if (!href || href === '#') return
      // Same-page heading links: scroll within the preview, no navigation.
      if (href.startsWith('#')) {
        const id = decodeURIComponent(href.slice(1))
        const heading = document.getElementById(id)
        if (heading) heading.scrollIntoView({ behavior: 'smooth', block: 'start' })
        return
      }
      // http(s) / mailto always leave the app via the OS browser.
      if (/^(https?:|mailto:)/i.test(href)) { void openExternal(href); return }
      // Protocol-relative link from a static-site export.
      if (href.startsWith('//')) { void openExternal(`https:${href}`); return }
      // A relative .md link points at another note in this vault. Strip the
      // anchor/suffix and reuse the wiki resolver instead of navigating away.
      const note = href.split('#')[0].split('?')[0].replace(/^\.\//, '')
      if (note && /\.(md|markdown|txt)$/i.test(note)) {
        onWiki(note.replace(/\.(md|markdown|txt)$/i, ''))
        return
      }
      // Anything else relative (e.g. a link to an image): open as a vault
      // attachment through the external handler only if it is absolute web;
      // otherwise ignore rather than risk another in-app navigation.
      return
    }
    const block = target.closest('[data-line]') as HTMLElement | null
    if (block) onJump(Number(block.dataset.line || 0))
  }

  const assetName = asset ? (asset.split('/').pop() || asset) : ''
  // The tree may hold either a real disk path or its URI-encoded form. Try
  // both before declaring the picture missing: a literal `%20` inside a file
  // name must be encoded verbatim, while `%20` standing for a space must be
  // decoded first.
  const urls = asset
    ? [assetDiskUrl(asset), assetUrl(asset)].filter((v, i, a) => a.indexOf(v) === i)
    : []
  const src = asset
    ? (mobileAssets ? (mobileSrc || BLANK_IMAGE) : (urls[Math.min(srcIndex, Math.max(0, urls.length - 1))] || ''))
    : ''

  return (
    <div className="preview-scroll" ref={containerRef} onScroll={onScroll}>
      {asset ? (
        <div className="asset-preview">
          <div className="asset-preview-bar">
            <span className="asset-preview-name" title={assetName}><Icon name="image" size={14} /> {assetName}</span>
            <button className="asset-preview-back" onClick={onCloseAsset}>返回笔记预览</button>
          </div>
          <div className="asset-preview-body">
            {failed ? (
              <div className="asset-preview-error">
                <Icon name="image" size={22} />
                <strong>图片无法加载</strong>
                <span>{assetName}</span>
                <p>文件可能已被移走或删除；历史版本里的图片仍可打开。</p>
              </div>
            ) : (
              <img
                src={src} alt={assetName}
                onLoad={() => setFailed(false)}
                onError={() => {
                  if (mobileAssets) { setFailed(true); return }
                  if (srcIndex + 1 < urls.length) setSrcIndex((v) => v + 1)
                  else setFailed(true)
                }}
              />
            )}
          </div>
        </div>
      ) : (
        <div className="preview-inner markdown-body" onClick={handleClick} dangerouslySetInnerHTML={{ __html: html }} />
      )}
    </div>
  )
}
