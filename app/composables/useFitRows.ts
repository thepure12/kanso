/**
 * Grows a textarea with its text: `rows` never below `min()` nor above `max()` (0 = no cap).
 *
 * Use this instead of UTextarea's `autoresize`, which on every keystroke sets the rows back to
 * the minimum, measures, sets them again and does it all once more after the next tick: two
 * forced layouts per key, each of the whole page around the textarea, because the textarea's
 * size changes each time. On a board with many cards that made typing lag.
 * Here typing measures once and only touches `rows` when the text no longer fits;
 * `fit(true)` (the text got shorter) resets to the minimum first so it can shrink.
 */
export function useFitRows(
  textarea: () => HTMLTextAreaElement | null | undefined,
  min: () => number,
  max: () => number = () => 0,
) {
  let metrics: { padding: number, lineHeight: number } | null = null

  function fit(shrink = false) {
    const el = textarea()
    if (!el) return
    const lo = min()
    const hi = max()
    if (shrink && Number(el.rows) !== lo) el.rows = lo
    if (el.scrollHeight <= el.clientHeight) return
    if (hi && Number(el.rows) >= hi) return
    if (!metrics) {
      const cs = getComputedStyle(el)
      metrics = { padding: Number.parseFloat(cs.paddingTop) + Number.parseFloat(cs.paddingBottom), lineHeight: Number.parseFloat(cs.lineHeight) }
    }
    if (!metrics.lineHeight) return
    const rows = Math.max(lo, Math.ceil((el.scrollHeight - metrics.padding) / metrics.lineHeight))
    const next = hi ? Math.min(rows, hi) : rows
    if (Number(el.rows) !== next) el.rows = next
  }

  /** Forget the measured line height and padding (the font or layout changed). */
  function reset() {
    metrics = null
  }

  return { fit, reset }
}

/**
 * `useFitRows` for a UTextarea's text: fits after each change (post flush, so the DOM holds the
 * new text) and once mounted.
 */
export function useFitTextareaRows(
  textarea: () => HTMLTextAreaElement | null | undefined,
  text: () => string,
  min: () => number,
  max?: () => number,
) {
  const rows = useFitRows(textarea, min, max)
  watch(text, (now, before) => rows.fit(now.length < (before?.length ?? 0)), { flush: 'post' })
  watch(textarea, (el) => { if (el) rows.fit(true) }, { flush: 'post', immediate: true })
  return rows
}
