/** The page `kanso agent serve` shows: plain HTML, CSS and JS, no build step and no outside requests. */

export const agentPageHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Kanso agents</title>
<link rel="stylesheet" href="/app.css">
<script src="/app.js" defer></script>
</head>
<body>
<header>
  <h1>Kanso agents</h1>
  <span id="host"></span>
  <button type="button" id="refresh">Refresh</button>
</header>
<main>
  <p id="message" role="status" hidden></p>
  <div id="agents"></div>
  <section id="logs" hidden>
    <div class="logs-head">
      <h2 id="logs-title">Logs</h2>
      <label>Lines <select id="logs-lines"><option>100</option><option selected>200</option><option>500</option><option>2000</option></select></label>
      <label><input type="checkbox" id="logs-follow" checked> Follow</label>
      <button type="button" id="logs-close">Close</button>
    </div>
    <pre id="logs-text"></pre>
  </section>
</main>
<footer>Install agents with <code>kanso agent install</code> or <code>kanso agent setup</code>. This page only manages the ones installed for this user.</footer>
</body>
</html>
`

export const agentPageCss = `
:root { color-scheme: light dark; --bg: #f7f7f8; --panel: #fff; --text: #1f2328; --muted: #6b7280; --border: #e3e4e8; --accent: #4f46e5; --ok: #15803d; --bad: #b91c1c; --warn: #b45309; }
@media (prefers-color-scheme: dark) { :root { --bg: #111318; --panel: #1a1d24; --text: #e6e7ea; --muted: #9aa0aa; --border: #2b2f38; --accent: #818cf8; --ok: #4ade80; --bad: #f87171; --warn: #fbbf24; } }
* { box-sizing: border-box; }
body { margin: 0; font: 14px/1.45 system-ui, sans-serif; background: var(--bg); color: var(--text); }
header { display: flex; align-items: center; gap: 12px; padding: 12px 20px; border-bottom: 1px solid var(--border); background: var(--panel); }
header h1 { font-size: 18px; margin: 0; }
#host { color: var(--muted); flex: 1; }
main { padding: 20px; max-width: 1100px; margin: 0 auto; }
footer { color: var(--muted); padding: 0 20px 20px; max-width: 1100px; margin: 0 auto; }
button { font: inherit; padding: 4px 10px; border-radius: 6px; border: 1px solid var(--border); background: var(--panel); color: var(--text); cursor: pointer; }
button:hover:not(:disabled) { border-color: var(--accent); }
button:disabled { opacity: .5; cursor: default; }
button.danger { color: var(--bad); }
.agent { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px; margin-bottom: 12px; }
.agent-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.agent-head h2 { font-size: 16px; margin: 0; }
.unit { color: var(--muted); font-family: ui-monospace, monospace; font-size: 12px; }
.badge { border-radius: 999px; padding: 1px 8px; font-size: 12px; border: 1px solid currentColor; }
.badge.active { color: var(--ok); } .badge.failed { color: var(--bad); } .badge.other { color: var(--warn); } .badge.inactive, .badge.muted { color: var(--muted); }
.actions { margin-left: auto; display: flex; gap: 6px; flex-wrap: wrap; }
dl { display: grid; grid-template-columns: max-content 1fr; gap: 2px 14px; margin: 10px 0 0; }
dt { color: var(--muted); } dd { margin: 0; overflow-wrap: anywhere; }
code, pre { font-family: ui-monospace, monospace; font-size: 12px; }
#message { padding: 8px 12px; border-radius: 6px; border: 1px solid var(--border); background: var(--panel); }
#message.error { color: var(--bad); border-color: currentColor; }
.empty { color: var(--muted); }
#logs { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 12px 16px; }
.logs-head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.logs-head h2 { font-size: 15px; margin: 0; flex: 1; }
#logs-text { max-height: 60vh; overflow: auto; white-space: pre-wrap; margin: 10px 0 0; }
`

export const agentPageJs = `'use strict'
// The access token comes in the URL fragment once; keep it for this tab and take it out of the address bar.
const fromHash = new URLSearchParams(location.hash.slice(1)).get('token')
if (fromHash) { sessionStorage.setItem('kanso-agents-token', fromHash); history.replaceState(null, '', location.pathname) }
const token = sessionStorage.getItem('kanso-agents-token') || ''
const $ = id => document.getElementById(id)
let shownLogs = null
let busy = false

function el(tag, props, ...children) {
  const node = document.createElement(tag)
  Object.assign(node, props || {})
  for (const c of children) if (c != null) node.append(c)
  return node
}

function message(text, error) {
  const m = $('message')
  m.hidden = !text
  m.textContent = text || ''
  m.className = error ? 'error' : ''
}

async function api(method, path) {
  const res = await fetch('/api' + path, { method, headers: { authorization: 'Bearer ' + token } })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error((body.error && body.error.message) || ('HTTP ' + res.status))
  return body
}

function badge(text, kind) { return el('span', { className: 'badge ' + kind, textContent: text }) }

const stateKinds = { running: 'active', failed: 'failed', stopped: 'inactive', 'not-installed': 'inactive' }
function statusBadge(s) { return badge(s.state, stateKinds[s.state] || 'other') }

function shellArg(arg) { return /^[\\w@%+=:,./-]+$/.test(arg) ? arg : "'" + arg.replace(/'/g, "'\\\\''") + "'" }

function named(list) { return list.map(x => x.name ? x.name + ' (' + x.id.slice(0, 8) + ')' : x.id).join(', ') }

function triggerText(s) {
  if (s.trigger === 'rules') return 'Agent rules of the board'
  if (s.trigger === 'notifications') return 'Notifications'
  if (s.trigger === 'columns') return 'Cards in ' + named(s.columns) + (s.activity.length ? ' (' + s.activity.join(', ') + ')' : '')
  if (s.trigger === 'activity') return 'Activity: ' + s.activity.join(', ')
  return 'Unknown'
}

function row(dl, label, value) { if (value) dl.append(el('dt', { textContent: label }), el('dd', {}, value)) }

function agentCard(a) {
  const s = a.summary
  const act = (label, run, opts) => el('button', { type: 'button', textContent: label, className: (opts && opts.danger) ? 'danger' : '', disabled: !!(opts && opts.disabled), onclick: run })
  const running = a.status.state === 'running'
  const dl = el('dl')
  row(dl, 'Runs', s.runs === 'claude' ? 'Claude' + (s.worktree ? ', worktree per card in ' + s.worktree : '') : s.runs === 'cmd' ? el('code', { textContent: s.cmd || '' }) : 'Unknown')
  row(dl, 'Trigger', triggerText(s))
  row(dl, 'Boards', named(s.boards))
  row(dl, 'Concurrency', s.concurrency > 1 ? String(s.concurrency) : '')
  row(dl, 'Site', a.site)
  row(dl, 'Directory', a.workdir)
  row(dl, 'State', a.status.detail)
  row(dl, 'Log', a.logPath)
  const runsAs = a.notes.find(n => n.startsWith('Runs as '))
  row(dl, 'Account', runsAs ? runsAs.replace(/^Runs as /, '').replace(/ on \\S+$/, '') : '')
  row(dl, 'Options', el('code', { textContent: a.args.map(shellArg).join(' ') }))
  return el('article', { className: 'agent' },
    el('div', { className: 'agent-head' },
      el('h2', { textContent: a.name || 'kanso-agent' }), el('span', { className: 'unit', textContent: a.id }), statusBadge(a.status),
      el('div', { className: 'actions' },
        act('Start', () => action(a, 'start'), { disabled: running }),
        act('Restart', () => action(a, 'restart')),
        act('Stop', () => action(a, 'stop'), { disabled: !running }),
        act('Logs', () => openLogs(a.id)),
        act('Uninstall', () => uninstall(a), { danger: true }))),
    dl)
}

async function load() {
  if (!token) { message('No access token: open the URL that "kanso agent serve" printed.', true); return }
  try {
    const { agents, manager } = await api('GET', '/agents')
    $('host').textContent = location.host + ' · ' + manager
    const list = $('agents')
    list.replaceChildren(...(agents.length ? agents.map(agentCard) : [el('p', { className: 'empty', textContent: 'No agents are installed for this user.' })]))
  } catch (err) { message(err.message, true) }
}

async function action(a, what) {
  if (busy) return
  busy = true
  message({ start: 'Starting ', stop: 'Stopping ', restart: 'Restarting ' }[what] + a.id + '…')
  try { await api('POST', '/agents/' + encodeURIComponent(a.id) + '/' + what); message('') } catch (err) { message(err.message, true) }
  busy = false
  await load()
  if (shownLogs === a.id) await loadLogs()
}

async function uninstall(a) {
  if (!confirm('Uninstall ' + a.id + '? It is stopped and its service definition and environment file are removed. The token is not revoked.')) return
  try {
    await api('DELETE', '/agents/' + encodeURIComponent(a.id))
    message('Removed ' + a.id + '. Revoke its token in Kanso if nothing else uses it.')
    if (shownLogs === a.id) closeLogs()
  } catch (err) { message(err.message, true) }
  await load()
}

async function loadLogs() {
  if (!shownLogs) return
  const pre = $('logs-text')
  const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 4
  try {
    const { text } = await api('GET', '/agents/' + encodeURIComponent(shownLogs) + '/logs?lines=' + $('logs-lines').value)
    pre.textContent = text || '(no log lines)'
  } catch (err) { pre.textContent = err.message }
  if (atBottom) pre.scrollTop = pre.scrollHeight
}

function openLogs(id) {
  shownLogs = id
  $('logs').hidden = false
  $('logs-title').textContent = 'Logs: ' + id
  $('logs-text').textContent = ''
  loadLogs().then(() => { const pre = $('logs-text'); pre.scrollTop = pre.scrollHeight })
  $('logs').scrollIntoView({ behavior: 'smooth' })
}

function closeLogs() { shownLogs = null; $('logs').hidden = true }

$('host').textContent = location.host
$('refresh').onclick = () => { load(); loadLogs() }
$('logs-close').onclick = closeLogs
$('logs-lines').onchange = loadLogs
setInterval(() => { if (!document.hidden) load() }, 5000)
setInterval(() => { if (!document.hidden && $('logs-follow').checked) loadLogs() }, 3000)
load()
`
