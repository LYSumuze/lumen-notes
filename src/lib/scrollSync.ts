/**
 * Two-way scroll mapping between the CodeMirror source pane and the rendered
 * reading pane. Block-level elements carry `data-line` (see sourceLinePlugin).
 * Positions are interpolated between two neighbouring anchors so scrolling
 * feels continuous rather than snapping paragraph by paragraph.
 */
import type { EditorHandle } from '../types'

interface Anchor { line: number; top: number }

/** One element carrying `data-line`. `h` is its rendered height, which for a
 *  paragraph of consecutive source lines covers many lines at once. */
interface Block { line: number; top: number; h: number }

export class ScrollSync {
  private anchors: Anchor[] = []
  private lock: 'editor' | 'preview' | null = null
  private timer: number | undefined
  private enabled = true

  constructor(
    private getEditor: () => EditorHandle | null,
    private getPreview: () => HTMLElement | null
  ) {}

  setEnabled(v: boolean) { this.enabled = v }

  /**
   * Every `data-line` block of the rendered pane, in content coordinates
   * (`top` is measured from the top of the scrolled document, not the
   * viewport) and ordered by source line. A pane switched away is
   * `display:none`, which reports zero-sized rects for every block, so an
   * empty list is returned instead of anchors pinned to 0.
   */
  private blocks(container: HTMLElement): Block[] {
    if (!container.clientHeight) return []
    const baseTop = container.getBoundingClientRect().top - container.scrollTop
    const map = new Map<number, Block>()
    for (const el of container.querySelectorAll<HTMLElement>('[data-line]')) {
      const line = Number(el.getAttribute('data-line'))
      if (!Number.isFinite(line)) continue
      const r = el.getBoundingClientRect()
      const top = r.top - baseTop
      const prev = map.get(line)
      // Nested rows (e.g. a cell inside a table) repeat the parent's line; the
      // outermost / highest one is the anchor that matters.
      if (!prev || top < prev.top) map.set(line, { line, top, h: r.height })
    }
    return [...map.values()].sort((a, b) => a.line - b.line || a.top - b.top)
  }

  /**
   * Source lines covered by `blocks[i]`. Markdown renders consecutive source
   * lines without a blank line between them as ONE element tagged with only
   * its first line — a 60-line paragraph is a single `data-line="12"` block
   * 1879px tall. Without this span, anything measured inside such a block
   * collapses to its first line.
   */
  private spanOf(blocks: Block[], i: number): number {
    const next = blocks[i + 1]
    return next ? Math.max(1, next.line - blocks[i].line) : 1
  }

  refresh() {
    const container = this.getPreview()
    if (!container) { this.anchors = []; return }
    // A pane switched away is `display:none`, which reports zero-sized rects for
    // every block. Measuring it would pin all anchors to 0 and make the next
    // jump land at the top of the document; drop them instead and let the
    // pane-visibility effect measure again once it is actually laid out.
    if (!container.clientHeight) { this.anchors = []; return }
    this.anchors = this.blocks(container)
      .map(({ line, top }) => ({ line, top }))
      // Only keep the first anchor per line, monotonically increasing in top.
      .filter((a, i, arr) => i === 0 || (a.line > arr[i - 1].line && a.top >= arr[i - 1].top - 2))
  }

  private claim(who: 'editor' | 'preview', force = false) {
    if (!this.enabled) return false
    if (this.lock && this.lock !== who) return false
    if (!force && this.lock === who && !this.timer) return false
    this.lock = who
    if (this.timer) clearTimeout(this.timer)
    this.timer = window.setTimeout(() => { this.lock = null; this.timer = undefined }, 160)
    return true
  }

  private pair(line: number): [Anchor, Anchor] | null {
    const a = this.anchors
    if (!a.length) return null
    let i = a.length - 1
    while (i > 0 && a[i].line > line) i--
    const first = a[i]
    const second = a[i + 1] || { line: first.line + 1, top: first.top + 40 }
    return [first, second]
  }

  /** Source pane scrolled -> move reading pane. */
  onEditorScroll() {
    if (!this.claim('editor')) return
    const editor = this.getEditor()
    const preview = this.getPreview()
    if (!editor || !preview || !this.anchors.length) return
    const line = editor.getTopLine()
    const pair = this.pair(line)
    if (!pair) return
    const [a, b] = pair
    const ratio = b.line > a.line ? Math.min(1, Math.max(0, (line - a.line) / (b.line - a.line))) : 0
    const top = a.top + ratio * (b.top - a.top)
    if (Math.abs(preview.scrollTop - top) > 1) preview.scrollTop = top
  }

  /** Reading pane scrolled -> move source pane. */
  onPreviewScroll() {
    if (!this.claim('preview')) return
    const editor = this.getEditor()
    const preview = this.getPreview()
    if (!editor || !preview || !this.anchors.length) return
    const y = preview.scrollTop
    const a = this.anchors
    let i = a.length - 1
    while (i > 0 && a[i].top > y) i--
    const first = a[i]
    const second = a[i + 1] || { line: first.line + 1, top: first.top + 40 }
    const ratio = second.top > first.top ? Math.min(1, Math.max(0, (y - first.top) / (second.top - first.top))) : 0
    editor.scrollToLine(Math.max(1, Math.round(first.line + ratio * (second.line - first.line)) + 1), false)
  }

  /**
   * Content-space top of `line`, measured straight from the DOM. The anchor
   * table is only an interpolation hint for scroll linkage: it is empty
   * whenever the pane has not been measured yet (e.g. right after switching
   * from edit to reading), and a jump must not depend on it.
   */
  private blockTop(line: number): number | null {
    const container = this.getPreview()
    if (!container) return null
    const blocks = this.blocks(container)
    if (!blocks.length) return null
    let i = blocks.length - 1
    while (i > 0 && blocks[i].line > line) i--
    const b = blocks[i]
    const span = this.spanOf(blocks, i)
    if (span <= 1 || b.h <= 0) return b.top
    // Interpolate inside the block: source line `b.line + span` sits at its
    // bottom edge, so line N of that span sits proportionally down the box.
    const ratio = Math.min(1, Math.max(0, (line - b.line) / span))
    return b.top + ratio * b.h
  }

  /**
   * Source line whose text sits at (or just above) the reading pane's top
   * edge, measured from the DOM. The anchor table cannot answer this on a
   * phone: the pane is `display:none` most of the time, and every entry is
   * cleared whenever it is measured while hidden.
   */
  previewTopLine(): number | null {
    const container = this.getPreview()
    if (!container || !container.clientHeight) return null
    const blocks = this.blocks(container)
    if (!blocks.length) return null
    const y = container.scrollTop
    let i = 0
    // The block visually closest to (but not below) the top edge wins, so a
    // nested row inside a table reports its own line rather than the table's.
    for (let j = 0; j < blocks.length; j++) if (blocks[j].top <= y + 24) i = j
    const b = blocks[i]
    const span = this.spanOf(blocks, i)
    if (span <= 1 || b.h <= 0) return b.line
    // Pixel ratio alone is a rough guide inside a multi-line block: a source
    // line that wraps takes several visual lines. Ask the caret which visual
    // line is at the top edge and scale it by the block's share of the
    // document — exact for a paragraph of soft-wrapped lines.
    const visual = this.visualOffset(container, b)
    const ratio = visual
      ? visual.before / visual.total
      : Math.min(1, Math.max(0, (y - b.top) / b.h))
    const max = blocks[i + 1] ? blocks[i + 1].line - 1 : b.line + span
    return Math.max(b.line, Math.min(max, b.line + Math.round(ratio * span)))
  }

  /**
   * Visual lines preceding the pane's top edge, inside `b`, and the block's
   * total visual line count. Returns null when the caret does not resolve to
   * that block (the top edge can sit in the margin between two blocks) or when
   * the browser has no hit-test helper.
   */
  private visualOffset(container: HTMLElement, b: Block): { before: number; total: number } | null {
    const doc = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null }
    if (!doc.caretRangeFromPoint) return null
    const box = container.getBoundingClientRect()
    const x = box.left + Math.min(28, Math.max(8, container.clientWidth / 2))
    const range = doc.caretRangeFromPoint(x, box.top + 1)
    if (!range || !range.startContainer) return null
    const node = range.startContainer
    const host = (node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement)
      ?.closest?.('[data-line]') as HTMLElement | null
    if (!host || Number(host.getAttribute('data-line')) !== b.line) return null
    // One rect per visual line; inline children can report several rects on the
    // same line, so dedupe by rounded top.
    const lines = (r: Range) => {
      const seen = new Set<number>()
      let n = 0
      for (const rect of Array.from(r.getClientRects())) {
        if (rect.height <= 0) continue
        const key = Math.round(rect.top)
        if (seen.has(key)) continue
        seen.add(key)
        n++
      }
      return n
    }
    const total = document.createRange()
    total.selectNodeContents(host)
    const all = lines(total)
    if (!all) return null
    const before = document.createRange()
    before.setStart(host, 0)
    before.setEnd(node, range.startOffset)
    return { before: lines(before), total: all }
  }

  /**
   * Clicked in the source: bring the matching rendered block to the top.
   * `smooth` is false on the phone, where both panes carry the same line at the
   * same moment — an animated 300ms slide would open a window in which the two
   * panes visibly disagree.
   */
  jumpFromEditor(line: number, smooth = true) {
    const preview = this.getPreview()
    if (!preview) return
    // Opening a note while the phone sits in reading mode unmounts / hides the
    // pane in the same commit, so the anchor table is stale or empty here —
    // `blockTop` measures the live DOM instead and needs no refresh.
    const top = this.blockTop(line)
    if (top === null) return
    this.claim('editor', true) // suppress the echo from the preview scroll event
    preview.scrollTo({ top: Math.max(0, top - 8), behavior: smooth ? 'smooth' : 'auto' })
    this.flash(preview, line)
  }

  /** Clicked in the reading pane: put the caret on the matching source line. */
  jumpFromPreview(line: number) {
    const editor = this.getEditor()
    if (!editor) return
    this.claim('preview', true)
    editor.scrollToLine(line + 1, true)
    this.flash(this.getPreview(), line)
  }

  private flash(preview: HTMLElement | null, line: number) {
    if (!preview) return
    const el = preview.querySelector<HTMLElement>(`[data-line="${line}"]`)
    if (!el) return
    el.classList.remove('sync-flash')
    void el.offsetWidth
    el.classList.add('sync-flash')
    window.setTimeout(() => el.classList.remove('sync-flash'), 900)
  }
}
