export default defineAppConfig({
  ui: {
    colors: { primary: 'indigo', neutral: 'zinc' },
    // Marker classes for the personal "depth" look (shared/uiStyle.ts). They
    // do nothing alone: main.css styles them under [data-ui-style] (html or a LookPicker tile).
    button: {
      variants: {
        variant: {
          solid: 'ui-raised ui-raised-solid',
          outline: 'ui-raised',
          soft: 'ui-raised',
          subtle: 'ui-raised',
        },
      },
    },
    card: { slots: { root: 'ui-surface' } },
    header: { slots: { root: 'ui-header' } },
    input: { variants: { variant: { outline: 'ui-inset', subtle: 'ui-inset' } } },
    textarea: { variants: { variant: { outline: 'ui-inset', subtle: 'ui-inset' } } },
    select: { variants: { variant: { outline: 'ui-inset', subtle: 'ui-inset' } } },
    selectMenu: { variants: { variant: { outline: 'ui-inset', subtle: 'ui-inset' } } },
    inputMenu: { variants: { variant: { outline: 'ui-inset', subtle: 'ui-inset' } } },
    // Long tooltips (card titles, name lists) wrap instead of being cut off.
    tooltip: {
      slots: {
        content: 'h-auto min-h-6 max-w-80',
        text: 'whitespace-normal! break-words',
      },
    },
  },
})
