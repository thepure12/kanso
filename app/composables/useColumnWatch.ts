/**
 * Watching columns (personal, `BoardDetail.watchedColumnIds`): the user is
 * notified when a card is created in or moved into a watched column. Changes
 * `board` in place first and puts it back when the request fails.
 */
export function useColumnWatch() {
  const { t } = useI18n()
  const toast = useToast()
  const showError = useApiError()

  function watching(board: { watchedColumnIds?: string[] } | null | undefined, columnId: string) {
    return !!board?.watchedColumnIds?.includes(columnId)
  }

  async function setWatching(board: { id: string, watchedColumnIds?: string[] }, column: { id: string, title: string }, on: boolean, quiet = false) {
    const old = board.watchedColumnIds ?? []
    if (old.includes(column.id) === on) return
    board.watchedColumnIds = on ? [...old, column.id] : old.filter(id => id !== column.id)
    try {
      await api(`/api/columns/${column.id}/watch`, { method: on ? 'PUT' : 'DELETE' })
      if (!quiet) {
        toast.add({
          title: t(on ? 'board.column.watchOn' : 'board.column.watchOff', { title: column.title }),
          icon: on ? 'i-lucide-bell-ring' : 'i-lucide-bell-off',
          color: 'neutral',
          duration: 3000,
        })
      }
    }
    catch (err) {
      board.watchedColumnIds = old
      showError(err, t('board.column.watchFailed'))
    }
  }

  /** The column menu's checkbox (everyone, viewers too; off while offline). */
  function menuItem(board: { id: string, watchedColumnIds?: string[] } | null | undefined, column: { id: string, title: string }, disabled = false) {
    const on = watching(board, column.id)
    return {
      label: t('board.column.watch'),
      description: t('board.column.watchDescription'),
      icon: on ? 'i-lucide-bell-ring' : 'i-lucide-bell',
      type: 'checkbox' as const,
      checked: on,
      disabled: disabled || !board,
      onUpdateChecked: (checked: boolean) => { if (board) setWatching(board, column, checked) },
    }
  }

  return { watching, setWatching, menuItem }
}
