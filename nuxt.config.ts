import { fileURLToPath } from 'node:url'

// Sub-path deployments (https://host/kanso/): set NUXT_APP_BASE_URL=/kanso/ at build
// time (in .env, or as the Docker build arg). Nuxt routes, $fetch and assets follow it;
// app/utils/basePath.ts and server/utils/basePath.ts cover the hand-built URLs.
const baseURL = `/${(process.env.NUXT_APP_BASE_URL ?? '').replace(/^\/+|\/+$/g, '')}/`.replace('//', '/')

export default defineNuxtConfig({
  compatibilityDate: '2026-10-01',
  modules: ['@nuxt/ui', 'nuxt-auth-utils', '@nuxtjs/i18n', '@vite-pwa/nuxt'],
  app: {
    baseURL,
    head: {
      link: [
        { rel: 'icon', type: 'image/svg+xml', href: `${baseURL}favicon.svg` },
        { rel: 'apple-touch-icon', href: `${baseURL}apple-touch-icon-180x180.png` },
      ],
      // viewport-fit=cover: the installed app draws edge to edge, so the area behind
      // Android's navigation bar shows the page background instead of the manifest's
      // white theme_color; the layout pads by env(safe-area-inset-*).
      // theme-color tags come from app.vue (app/utils/themeColor.ts).
      viewport: 'width=device-width, initial-scale=1, viewport-fit=cover',
    },
  },
  css: ['~/assets/css/main.css'],
  devtools: { enabled: true },
  // No server sourcemaps in builds: Nitro chains a map through every bundled module,
  // which roughly doubled the build's peak memory and got it OOM-killed on a 3 GB host.
  // Dev keeps them (Nuxt turns them on there regardless).
  sourcemap: { server: false, client: false },
  icon: {
    // The server bundles whole icon collections; simple-icons is 4.6 MB for the three
    // sign-in logos, so those go into the client bundle instead and only lucide stays.
    serverBundle: { collections: ['lucide'] },
    clientBundle: { icons: ['simple-icons:discord', 'simple-icons:github', 'simple-icons:google'] },
    // The collections the app uses. Without this the client resolves every icon name against
    // the whole iconify list (and sorts that reactive list each time), a quarter of a
    // second of a big board's hydration.
    collections: ['lucide', 'simple-icons'],
  },
  // Service worker scripts: always revalidate, so neither the browser's HTTP cache
  // (it may serve importScripts from it) nor a proxy keeps an old copy. Matched
  // below the base path.
  routeRules: {
    '/sw.js': { headers: { 'cache-control': 'no-cache' } },
    '/push-sw.js': { headers: { 'cache-control': 'no-cache' } },
  },
  hooks: {
    // One column of a board on its own page (/boards/:id/lists/:columnId). The file sits
    // under pages/boards/[id]/, which makes it a child of the board page; hoist it to a
    // top-level route so app/pages/boards/[id].vue needs no <NuxtPage>.
    'pages:extend'(pages) {
      const board = pages.find(p => p.file?.endsWith('/pages/boards/[id].vue'))
      const column = board?.children?.find(p => p.file?.endsWith('/pages/boards/[id]/lists/[columnId].vue'))
      if (!board || !column) return
      board.children = board.children!.filter(p => p !== column)
      pages.push({ ...column, path: '/boards/:id()/lists/:columnId()' })
    },
  },
  vite: {
    server: {
      allowedHosts: ['renningert-framework-lan.dm.org', 'renningert-framework-wlan.dm.org'],
    },
  },
  nitro: {
    experimental: { tasks: true },
    // The kanso CLI (cli/dist/kanso.mjs, built by `pnpm build` before Nuxt) bundled into the
    // server and served at /cli/kanso.mjs (server/routes/cli/), next to /cli/install.sh.
    serverAssets: [{ baseName: 'cli', dir: fileURLToPath(new URL('./cli/dist', import.meta.url)) }],
    // Email digests every 15 minutes, each at its own time (server/tasks/notifications/digest.ts);
    // recurring cards (server/tasks/cards/recurring.ts); board automations (server/tasks/cards/automations.ts); trash purge (server/tasks/cards/trash.ts); GitHub issue import (server/tasks/git/sync.ts); card reminders (server/tasks/cards/reminders.ts); webhook retries (server/tasks/webhooks/deliver.ts); push retries (server/tasks/push/deliver.ts).
    scheduledTasks: { '*/15 * * * *': ['notifications:digest', 'cards:recurring', 'git:sync'], '0 * * * *': ['cards:automations'], '30 3 * * *': ['cards:trash'], '* * * * *': ['webhooks:deliver', 'push:deliver', 'matrix:deliver', 'cards:reminders'] },
  },
  // UI text lives in i18n/locales/<code>.json (lazy-loaded). No URL prefixes: the
  // locale comes from the user's saved preference (users.locale, applied by the
  // default layout), else the cookie, else the browser. Server text (mails,
  // webhooks) reads the same files through server/utils/i18n.ts.
  i18n: {
    strategy: 'no_prefix',
    defaultLocale: 'en',
    locales: [
      { code: 'en', language: 'en-US', name: 'English', file: 'en.json' },
      { code: 'de', language: 'de-DE', name: 'Deutsch', file: 'de.json' },
    ],
    detectBrowserLanguage: { useCookie: true, cookieKey: 'i18n_locale', fallbackLocale: 'en' },
  },
  // Installable app with an offline copy (production builds only; devOptions off).
  // The service worker precaches the static build and keeps NetworkFirst copies of
  // pages and of the board/card/me API reads, so boards and cards opened before stay
  // viewable offline. Those two caches hold one user's data: app/plugins/cacheOwner.client.ts
  // clears them on sign-out and user change. Auth routes, SSE streams, attachments
  // and non-GET requests are never cached.
  pwa: {
    registerType: 'prompt',
    registerWebManifestInRouteRules: true,
    client: { installPrompt: true, periodicSyncForUpdates: 3600 },
    manifest: {
      name: 'Kanso',
      short_name: 'Kanso',
      description: 'Shared kanban boards',
      lang: 'en',
      start_url: baseURL,
      scope: baseURL,
      display: 'standalone',
      theme_color: '#ffffff',
      background_color: '#ffffff',
      icons: [
        { src: `${baseURL}pwa-192x192.png`, sizes: '192x192', type: 'image/png' },
        { src: `${baseURL}pwa-512x512.png`, sizes: '512x512', type: 'image/png' },
        { src: `${baseURL}maskable-icon-192x192.png`, sizes: '192x192', type: 'image/png', purpose: 'maskable' },
        { src: `${baseURL}maskable-icon-512x512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    },
    workbox: {
      // Server-rendered app: no HTML app shell to fall back to; pages are cached below.
      navigateFallback: null,
      globPatterns: ['**/*.{js,css,svg,png,ico,woff,woff2}'],
      cleanupOutdatedCaches: true,
      // Web Push handlers (public/push-sw.js), resolved next to sw.js, so under the base path too.
      importScripts: ['push-sw.js'],
      // Cache names must match app/utils/pwaCache.ts (userCacheNames). The patterns are
      // serialised into sw.js and cannot see baseURL: they match the path below the
      // service worker's scope (the base path), so they work at the root and under it.
      runtimeCaching: [
        {
          // Page loads, except sign-in/sign-up/reset pages, /auth/* (OAuth, email links) and calendar feeds (/ical/*).
          urlPattern: ({ request, url, sameOrigin }) => sameOrigin && request.mode === 'navigate'
            && !/^\/(?:auth|api|ical|login|register|forgot-password|reset-password)(?:\/|$)/
              .test(url.pathname.slice(new URL((self as unknown as { registration: { scope: string } }).registration.scope).pathname.length - 1)),
          handler: 'NetworkFirst',
          options: { cacheName: 'kanso-pages', networkTimeoutSeconds: 3, cacheableResponse: { statuses: [200] }, expiration: { maxEntries: 50 } },
        },
        {
          // GET /api/me, /api/my-work, /api/boards, /api/boards/:id, /api/cards/:id (not their sub-routes or event streams).
          urlPattern: ({ url, sameOrigin }) => sameOrigin
            && /^\/api\/(?:me|my-work|boards|boards\/[0-9a-f-]{36}|cards\/[0-9a-f-]{36})$/
              .test(url.pathname.slice(new URL((self as unknown as { registration: { scope: string } }).registration.scope).pathname.length - 1)),
          handler: 'NetworkFirst',
          method: 'GET',
          options: { cacheName: 'kanso-api', networkTimeoutSeconds: 3, cacheableResponse: { statuses: [200] }, expiration: { maxEntries: 200 } },
        },
        {
          // Icons served by @nuxt/icon (same for every user).
          urlPattern: ({ url, sameOrigin }) => sameOrigin
            && url.pathname.slice(new URL((self as unknown as { registration: { scope: string } }).registration.scope).pathname.length - 1).startsWith('/api/_nuxt_icon/'),
          handler: 'StaleWhileRevalidate',
          options: { cacheName: 'kanso-icons', cacheableResponse: { statuses: [200] }, expiration: { maxEntries: 50 } },
        },
      ],
    },
    devOptions: { enabled: false },
  },
  runtimeConfig: {
    databaseUrl: '',
    authDatabaseUrl: '',
    // The instance admin. Can always sign up and becomes admin once the email is
    // verified; then edits sign-up settings and manages users at /admin.
    adminEmail: '',
    // Key for TOTP secrets at rest (NUXT_TOTP_KEY, 32+ characters). Empty: derived
    // from the session password. Changing either makes stored secrets unreadable.
    totpKey: '',
    // Base URL of the Anthropic API for the built-in assistant (NUXT_ANTHROPIC_API_URL);
    // empty = the SDK's default. Tests point it at a fake.
    anthropicApiUrl: '',
    // SMTP connection URL for sign-up confirmation emails, e.g. smtps://user:pass@host:465.
    // With no SMTP URL, logLinks prints the link to the console instead (default in dev).
    // NUXT_WEBHOOK_ALLOW_PRIVATE=true lets webhooks reach loopback and private
    // addresses. For development and tests only: it opens the server to SSRF.
    webhook: { allowPrivate: false },
    // GitHub's REST API for linked repositories (server/utils/gitLinks.ts); NUXT_GITHUB_API_URL, for tests.
    github: { apiUrl: 'https://api.github.com' },
    // Web Push (server/utils/push.ts). VAPID keys as base64url (`npx web-push
    // generate-vapid-keys`); empty: derived from the session password. subject:
    // contact for push services (https: or mailto:), empty: site URL or admin email.
    push: { vapidPublicKey: '', vapidPrivateKey: '', subject: '' },
    mail: { smtpUrl: '', from: '', logLinks: process.env.NODE_ENV !== 'production' },
    public: {
      // Base URL for links in emails, e.g. https://kanban.example.com. Required in production.
      siteUrl: '',
    },
    // Browsers drop Secure cookies over plain http on hosts other than localhost (LAN dev access).
    // Under a base path the cookie is scoped to it and renamed, so another Nuxt app on
    // the same host (default name nuxt-session) neither sees nor overwrites it.
    // cookie.maxAge: without it the cookie has no expiry and lives only as long
    // as the browser session, which installed mobile apps end whenever the
    // system closes them (signed out on every launch). Max-Age counts from each
    // write, and requireSessionUser re-writes the cookie once a day, so it runs
    // out only after 60 days without a visit. (Not session.maxAge: h3 counts
    // that from the session's first creation, which no rewrite resets.)
    session: {
      ...(baseURL === '/' ? {} : { name: 'kanso-session' }),
      cookie: { secure: process.env.NODE_ENV === 'production', path: baseURL.replace(/(.)\/$/, '$1'), maxAge: 60 * 60 * 24 * 60 },
    },
  },
})
