import type { Ref } from 'vue'
import { AUTOPLAY_DEFAULT, type CarouselSpot } from '~/utils/carouselColumns'

export interface ColumnAutoplayOptions {
  /** Every column of the page (stored settings of other columns are pruned on save). */
  columnIds: Ref<string[]>
  /** localStorage keys: carousel columns and auto-play settings. */
  carouselKey: string
  autoplayKey: string
  /** Shown card ids of a column in order: a carousel's slides. */
  slides: (columnId: string) => string[]
  /** Collapsed columns (narrow strips) neither step nor scroll. */
  collapsed: (columnId: string) => boolean
  /** Whole-page pause: another view shown, a drag, a dialog... (the hidden tab is added here). */
  waiting: () => boolean
  /** Columns laid out as rows: auto-scroll goes right/left instead of down/up. */
  horizontal: () => boolean
}

/**
 * Carousel and auto-play columns, shared by the board page and custom views.
 *
 * A carousel column shows one card at a time with previous/next buttons (the shown card is
 * page state, remembered by id). Auto-play (`useCarouselAutoplay`) steps a carousel round in
 * a loop every few seconds; any other column scrolls its card list in an endless loop like a
 * queue: the page renders copies of the cards after the real ones (`data-loop-copy`, while
 * `looping` holds the column) and the list (`data-loop-list="<columnId>"`) jumps back by one
 * set of cards. Both wait while the column is hovered by a mouse or holds keyboard focus
 * (`hold*` handlers on the column element) and while `waiting()` or the tab is hidden;
 * carousels also while paused with the play/pause button.
 */
export function useColumnAutoplay(opts: ColumnAutoplayOptions) {
  const { t } = useI18n()
  const carouselColumns = useCollapsedColumns('', opts.columnIds, { key: opts.carouselKey })
  const autoplay = useCarouselAutoplay('', opts.columnIds, { key: opts.autoplayKey })

  // The card each carousel shows (this page only, not stored).
  const spots = ref<Record<string, CarouselSpot>>({})
  /** Per carousel column: its slide ids and the index of the shown one. */
  const carousels = computed(() => {
    const map = new Map<string, { ids: string[], index: number }>()
    for (const columnId of opts.columnIds.value) {
      if (!carouselColumns.isCollapsed(columnId)) continue
      const ids = opts.slides(columnId)
      map.set(columnId, { ids, index: carouselIndex(ids, spots.value[columnId]) })
    }
    return map
  })
  /** Whether a card of a carousel column is out of sight (every slide but the shown one). */
  const carouselHides = (columnId: string, cardId: string) => {
    const c = carousels.value.get(columnId)
    return !!c && c.ids[c.index] !== cardId
  }
  const carouselShownId = (columnId: string) => {
    const c = carousels.value.get(columnId)
    return c ? c.ids[c.index] : undefined
  }
  function carouselShow(columnId: string, cardId: string) {
    const index = opts.slides(columnId).indexOf(cardId)
    if (index >= 0) spots.value = { ...spots.value, [columnId]: { id: cardId, index } }
  }
  const lastStep: Record<string, number> = {}
  /** Steps a carousel; false at either end (with `wrap`, it goes round instead). */
  function carouselGo(columnId: string, step: number, wrap = false) {
    const next = carouselStep(opts.slides(columnId), spots.value[columnId], step, wrap)
    if (!next) return false
    spots.value = { ...spots.value, [columnId]: next }
    lastStep[columnId] = Date.now()
    return true
  }

  const paused = ref(new Set<string>())
  const held = ref(new Set<string>())
  const playing = (columnId: string) => autoplay.speedOf(columnId) !== null && !paused.value.has(columnId)
  function togglePause(columnId: string) {
    const next = new Set(paused.value)
    if (!next.delete(columnId)) next.add(columnId)
    paused.value = next
  }
  function hold(columnId: string, on: boolean) {
    if (held.value.has(columnId) === on) return
    const next = new Set(held.value)
    if (on) next.add(columnId)
    else next.delete(columnId)
    held.value = next
  }
  /** Keyboard focus holds a column; a click's focus (on a card or the arrows) does not. */
  const keyboardFocus = (el: EventTarget | null) => el instanceof Element && el.matches(':focus-visible')
  function holdEnter(columnId: string, e: PointerEvent) {
    if (e.pointerType === 'mouse') hold(columnId, true)
  }
  /** Mouse leaves: still held while keyboard focus stays inside the column. */
  function holdLeave(columnId: string, e: PointerEvent) {
    if (e.pointerType !== 'mouse') return
    const active = document.activeElement
    hold(columnId, !!active && (e.currentTarget as HTMLElement).contains(active) && keyboardFocus(active))
  }
  function holdFocusIn(columnId: string, e: FocusEvent) {
    if (keyboardFocus(e.target)) hold(columnId, true)
  }
  /** focusout: still held while focus stays inside the column or the mouse is over it. */
  function holdFocusOut(columnId: string, e: FocusEvent) {
    const section = e.currentTarget as HTMLElement
    if (!(e.relatedTarget instanceof Node && section.contains(e.relatedTarget))) hold(columnId, section.matches(':hover'))
  }

  const isWaiting = () => document.hidden || opts.waiting()
  function tick() {
    const now = Date.now()
    const waiting = isWaiting()
    for (const [columnId, c] of carousels.value) {
      const speed = autoplay.speedOf(columnId)
      if (!speed) continue
      const last = lastStep[columnId]
      if (waiting || last === undefined || c.ids.length < 2 || !playing(columnId)
        || held.value.has(columnId) || opts.collapsed(columnId)) {
        lastStep[columnId] = now
        continue
      }
      if (now - last >= carouselStepSeconds(speed) * 1000) carouselGo(columnId, autoplay.reversed(columnId) ? -1 : 1, true)
    }
  }
  let timer: ReturnType<typeof setInterval> | undefined
  onMounted(() => { timer = setInterval(tick, 250) })
  onBeforeUnmount(() => clearInterval(timer))

  // Endless scrolling of auto-playing columns that are not carousels.
  const scrollingColumns = computed(() => opts.columnIds.value
    .filter(c => autoplay.speedOf(c) !== null && !carouselColumns.isCollapsed(c) && !opts.collapsed(c)))
  // Columns whose cards overflow, so they scroll and show copies of their cards after the real ones.
  const looping = ref(new Set<string>())
  const positions: Record<string, number> = {}
  function setLooping(columnId: string, on: boolean) {
    if (looping.value.has(columnId) === on) return
    const next = new Set(looping.value)
    if (on) next.add(columnId)
    else next.delete(columnId)
    looping.value = next
  }
  let frame: number | undefined
  let lastTime: number | undefined
  function scrollFrame(time: number) {
    frame = requestAnimationFrame(scrollFrame)
    const dt = lastTime === undefined ? 0 : Math.min(time - lastTime, 100) / 1000
    lastTime = time
    const waiting = isWaiting()
    for (const columnId of scrollingColumns.value) {
      const list = document.querySelector<HTMLElement>(`[data-loop-list="${columnId}"]`)
      if (!list) continue
      const cards = [...list.querySelectorAll<HTMLElement>(':scope > [data-card-id]')].filter(el => el.getClientRects().length > 0)
      if (cards.length < 1) {
        setLooping(columnId, false)
        continue
      }
      // One set of cards and the gap after it: where the copies start.
      const horizontal = opts.horizontal()
      const style = getComputedStyle(list)
      const gap = parseFloat(horizontal ? style.columnGap : style.rowGap) || 0
      const first = cards[0]!.getBoundingClientRect()
      const last = cards[cards.length - 1]!.getBoundingClientRect()
      const loop = (horizontal ? last.right - first.left : last.bottom - first.top) + gap
      const padding = horizontal
        ? parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
        : parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
      const viewport = (horizontal ? list.clientWidth : list.clientHeight) - (padding || 0)
      const overflows = loop - gap > viewport
      setLooping(columnId, overflows)
      if (!overflows) continue
      const current = horizontal ? list.scrollLeft : list.scrollTop
      let pos = positions[columnId]
      // Scrolled by hand (or by the browser) since the last frame: go on from there.
      if (pos === undefined || Math.abs(current - pos) > 2) pos = current
      if (!waiting && !held.value.has(columnId) && list.querySelector('[data-loop-copy]')) {
        const step = scrollPixelsPerSecond(autoplay.speedOf(columnId)!) * dt
        pos = loopScroll(pos, autoplay.reversed(columnId) ? -step : step, loop)
        if (horizontal) list.scrollLeft = pos
        else list.scrollTop = pos
      }
      positions[columnId] = pos
    }
  }
  watch(() => scrollingColumns.value.length > 0, (on) => {
    if (!import.meta.client) return
    if (on && frame === undefined) {
      lastTime = undefined
      frame = requestAnimationFrame(scrollFrame)
    }
    else if (!on && frame !== undefined) {
      cancelAnimationFrame(frame)
      frame = undefined
      looping.value = new Set()
    }
  }, { immediate: true })
  onBeforeUnmount(() => { if (frame !== undefined) cancelAnimationFrame(frame) })

  /**
   * The column menu's personal "Cards" section (everyone, viewers too): one card at a time,
   * auto-scroll ("Auto-advance" in a carousel), and once on, speed (a slider rendered by the
   * menu's `autoplay-speed` slot, see `AutoplaySpeedItem`) and direction.
   */
  function menuItems(columnId: string) {
    const carouselOn = carouselColumns.isCollapsed(columnId)
    const directions = carouselOn ? ['forward', 'backward'] as const : opts.horizontal() ? ['right', 'left'] as const : ['down', 'up'] as const
    return [{
      label: t('board.column.cardsHeading'),
      type: 'label' as const,
    }, {
      label: t('board.column.carousel'),
      icon: 'i-lucide-gallery-horizontal-end',
      type: 'checkbox' as const,
      checked: carouselOn,
      onUpdateChecked: (on: boolean) => carouselColumns.setCollapsed(columnId, on),
    }, {
      label: t(carouselOn ? 'board.column.autoAdvance' : 'board.column.autoScroll'),
      icon: carouselOn ? 'i-lucide-circle-play' : 'i-lucide-infinity',
      type: 'checkbox' as const,
      checked: autoplay.speedOf(columnId) !== null,
      onUpdateChecked: (on: boolean) => {
        autoplay.setAutoplay(columnId, on ? AUTOPLAY_DEFAULT : null)
        if (on && paused.value.has(columnId)) togglePause(columnId)
      },
    }, ...(autoplay.speedOf(columnId) === null ? [] : [{
      label: t('board.column.autoplaySpeed'),
      icon: 'i-lucide-gauge',
      slot: 'autoplay-speed' as const,
      onSelect: (e: Event) => e.preventDefault(),
    }, {
      label: t('board.column.autoplayDirection', { direction: t(`board.column.direction.${directions[Number(autoplay.reversed(columnId))]}`) }),
      icon: 'i-lucide-arrow-down-up',
      children: directions.map((direction, i) => ({
        label: t(`board.column.direction.${direction}`),
        type: 'checkbox' as const,
        checked: autoplay.reversed(columnId) === (i === 1),
        onUpdateChecked: () => autoplay.setReversed(columnId, i === 1),
      })),
    }])]
  }

  return {
    carouselColumns,
    autoplay,
    carousels,
    carouselHides,
    carouselShownId,
    carouselShow,
    carouselGo,
    playing,
    togglePause,
    held,
    hold,
    keyboardFocus,
    holdEnter,
    holdLeave,
    holdFocusIn,
    holdFocusOut,
    looping,
    menuItems,
  }
}
