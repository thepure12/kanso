/**
 * Personal look of the app (`users.ui_style`, `/account`). `flat` is the
 * default Nuxt UI look; the others give cards, columns, buttons and inputs
 * depth: `depth` (shown as "Soft") light shadows, `raised` sunken columns with
 * glossy raised cards and buttons, `paper` hard offset shadows, `glass`
 * translucent frosted panels, `embossed` soft UI, `outlined` bold lines,
 * `floating` large diffuse shadows, `neon` accent glows, `retro` bevels.
 * CSS under `[data-ui-style="<style>"]` (html, or a `LookPicker` preview tile) in
 * `app/assets/css/main.css`, marker classes from `app/app.config.ts`.
 */
export const uiStyles = ['flat', 'depth', 'raised', 'paper', 'glass', 'embossed', 'outlined', 'floating', 'neon', 'retro'] as const
export type UiStyle = typeof uiStyles[number]

export const isUiStyle = (v: unknown): v is UiStyle => typeof v === 'string' && (uiStyles as readonly string[]).includes(v)
