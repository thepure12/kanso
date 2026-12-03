/**
 * Personal look of the app (`users.ui_style`, `/account`). `flat` is the
 * default Nuxt UI look; `depth` gives cards, columns, buttons and inputs
 * shadows and a little gradient (CSS under `html[data-ui-style="depth"]` in
 * `app/assets/css/main.css`, marker classes from `app/app.config.ts`).
 */
export const uiStyles = ['flat', 'depth'] as const
export type UiStyle = typeof uiStyles[number]

export const isUiStyle = (v: unknown): v is UiStyle => typeof v === 'string' && (uiStyles as readonly string[]).includes(v)
