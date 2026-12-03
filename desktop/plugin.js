// Cron Calendar — a month/week calendar of every cron job across all profiles.
// Plain ESM, loaded uncompiled: UI is jsx() calls. Backend: dashboard/plugin_api.py.
import {
  host, useValue, useQuery, useQueryClient, Button, SegmentedControl, EmptyState, ErrorState, Skeleton,
  ConfirmDialog, Badge, Input, Textarea, profileColor, profileColorSoft, cn,
  ROUTES_AREA, SIDEBAR_NAV_AREA, PALETTE_AREA
} from '@hermes/plugin-sdk'
import { useState, useMemo } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'cron-calendar'
const PATH = '/cron-calendar'
const DAY = 86400000
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

// ---------- date helpers (all local time) ----------
const startOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate())
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
const mondayOf = d => addDays(startOfDay(d), -((d.getDay() + 6) % 7))
const dayKey = d => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
const sameDay = (a, b) => dayKey(a) === dayKey(b)
const hhmm = d => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

function rangeFor(view, anchor) {
  if (view === 'week') {
    const s = mondayOf(anchor)
    return { start: s, days: 7 }
  }
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1)
  const s = mondayOf(first)
  const last = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0)
  const weeks = Math.ceil(((last - s) / DAY + 1) / 7)
  return { start: s, days: weeks * 7 }
}

const colorOf = profile => profileColor(profile) || 'var(--ui-accent)'

// Group each job's occurrences by local day: { dayKey: [{ job, times: Date[] }] }
function bucket(jobs, hidden) {
  const map = new Map()
  for (const job of jobs) {
    if (hidden.has(job.profile)) continue
    const perDay = new Map()
    for (const iso of job.occurrences) {
      const d = new Date(iso)
      const k = dayKey(d)
      if (!perDay.has(k)) perDay.set(k, [])
      perDay.get(k).push(d)
    }
    for (const [k, times] of perDay) {
      if (!map.has(k)) map.set(k, [])
      map.get(k).push({ job, times })
    }
  }
  for (const list of map.values()) list.sort((a, b) => a.times[0] - b.times[0])
  return map
}

// ---------- pieces ----------
function Chip({ entry, selected, onSelect, week }) {
  const { job, times } = entry
  const color = colorOf(job.profile)
  const many = times.length > 1
  const label = many
    ? (week && times.length <= 4 ? `${job.name} · ${times.map(hhmm).join(', ')}` : `${job.name} ×${times.length}`)
    : `${hhmm(times[0])} ${job.name}`
  return jsxs('button', {
    type: 'button',
    title: `${job.name} (${job.profile}) — ${job.schedule}`,
    onClick: e => { e.stopPropagation(); onSelect(job) },
    className: cn(
      'flex w-full items-center gap-1 truncate rounded px-1.5 py-0.5 text-left text-[0.6875rem] leading-4 transition-colors',
      'border-l-2 hover:brightness-110',
      !job.enabled && 'opacity-50 [text-decoration:line-through_dotted]',
      selected && 'ring-1 ring-(--ui-accent)'
    ),
    style: { background: profileColorSoft(color, 18), borderLeftColor: color },
    children: [jsx('span', { className: 'truncate', children: label })]
  })
}

function DayCell({ date, inMonth, entries, selectedId, onSelect, onOpenWeek }) {
  const today = sameDay(date, new Date())
  const shown = entries.slice(0, 3)
  return jsxs('div', {
    className: cn(
      'flex min-h-0 flex-col gap-0.5 border-b border-r border-(--ui-stroke-secondary) p-1',
      !inMonth && 'bg-(--ui-surface-secondary,transparent) opacity-60'
    ),
    children: [
      jsx('button', {
        type: 'button', onClick: () => onOpenWeek(date),
        className: cn(
          'mb-0.5 self-start rounded-full px-1.5 text-[0.6875rem] tabular-nums hover:bg-(--chrome-action-hover)',
          today ? 'bg-(--ui-accent) font-semibold text-(--ui-accent-foreground,white)' : 'text-(--ui-text-secondary)'
        ),
        children: date.getDate()
      }),
      ...shown.map(en => jsx(Chip, { entry: en, selected: selectedId === `${en.job.profile}:${en.job.id}`, onSelect }, `${en.job.profile}:${en.job.id}`)),
      entries.length > 3 && jsx('button', {
        type: 'button', onClick: () => onOpenWeek(date),
        className: 'self-start px-1 text-[0.6875rem] text-(--ui-text-tertiary) hover:text-foreground',
        children: `+${entries.length - 3} more`
      })
    ]
  })
}

function MonthGrid({ range, anchor, byDay, selectedId, onSelect, onOpenWeek }) {
  const cells = []
  for (let i = 0; i < range.days; i++) {
    const d = addDays(range.start, i)
    cells.push(jsx(DayCell, {
      date: d, inMonth: d.getMonth() === anchor.getMonth(), entries: byDay.get(dayKey(d)) || [],
      selectedId, onSelect, onOpenWeek
    }, i))
  }
  return jsxs('div', { className: 'flex h-full min-h-0 flex-col', children: [
    jsx('div', { className: 'border-b border-(--ui-stroke-secondary) text-[0.6875rem] text-(--ui-text-tertiary)', style: { display:'grid',gridTemplateColumns:'repeat(7, minmax(0, 1fr))' },
      children: WEEKDAYS.map(w => jsx('div', { className: 'px-2 py-1', children: w }, w)) }),
    jsx('div', {
      className: 'min-h-0 flex-1 overflow-auto border-l border-t border-(--ui-stroke-secondary)',
      style: { display:'grid',gridTemplateColumns:'repeat(7, minmax(0, 1fr))', gridTemplateRows: `repeat(${range.days / 7}, minmax(6.5rem, 1fr))` },
      children: cells
    })
  ] })
}

function WeekGrid({ range, byDay, selectedId, onSelect }) {
  const cols = []
  for (let i = 0; i < 7; i++) {
    const d = addDays(range.start, i)
    const today = sameDay(d, new Date())
    const entries = byDay.get(dayKey(d)) || []
    cols.push(jsxs('div', {
      className: cn('flex min-h-0 flex-col gap-1 border-r border-(--ui-stroke-secondary) p-1.5', today && 'bg-(--chrome-action-hover)'),
      children: [
        jsxs('div', { className: 'mb-1 text-xs', children: [
          jsx('span', { className: 'text-(--ui-text-tertiary)', children: WEEKDAYS[i] + ' ' }),
          jsx('span', { className: cn('font-medium', today && 'text-(--ui-accent)'), children: d.getDate() })
        ] }),
        ...entries.map(en => jsx(Chip, { entry: en, week: true, selected: selectedId === `${en.job.profile}:${en.job.id}`, onSelect }, `${en.job.profile}:${en.job.id}`)),
        !entries.length && jsx('div', { className: 'text-[0.6875rem] text-(--ui-text-quaternary)', children: '—' })
      ]
    }, i))
  }
  return jsx('div', { className: 'h-full min-h-0 overflow-auto border-l border-t border-(--ui-stroke-secondary)', style: { display:'grid',gridTemplateColumns:'repeat(7, minmax(0, 1fr))', gridTemplateRows: '1fr' }, children: cols })
}

function Field({ label, children }) {
  return jsxs('div', { className: 'space-y-0.5', children: [
    jsx('div', { className: 'text-[0.6875rem] uppercase tracking-wide text-(--ui-text-quaternary)', children: label }),
    jsx('div', { className: 'break-words text-sm', children })
  ] })
}

const fmt = iso => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—')

const TZ_HINT = Intl.DateTimeFormat().resolvedOptions().timeZone

function EditForm({ ctx, job, onCancel, onSaved }) {
  const [f, setF] = useState({ name: job.name || '', schedule: job.schedule_raw || '', timezone: job.timezone || '', deliver: job.deliver || '', prompt: job.prompt || '' })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const set = k => e => setF(p => ({ ...p, [k]: e.target.value }))
  const L = text => jsx('div', { className: 'mb-1 text-[0.6875rem] uppercase tracking-wide text-(--ui-text-quaternary)', children: text })
  const save = async () => {
    setBusy(true); setErr(null)
    const body = {}
    for (const k of Object.keys(f)) {
      const orig = k === 'schedule' ? (job.schedule_raw || '') : (job[k] || '')
      if (f[k] !== orig) body[k] = f[k]
    }
    if (!Object.keys(body).length) { setBusy(false); onCancel(); return }
    try {
      await ctx.rest(`/jobs/${encodeURIComponent(job.profile)}/${encodeURIComponent(job.id)}`, { method: 'PATCH', body })
      host.notify({ kind: 'success', message: `Saved “${f.name || job.name}”` })
      onSaved()
    } catch (e) {
      setErr(String(e?.message || e))
    } finally { setBusy(false) }
  }
  return jsxs('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: [
    jsxs('div', { children: [L('Name'), jsx(Input, { value: f.name, onChange: set('name') })] }),
    jsxs('div', { children: [L('Schedule'), jsx(Input, { value: f.schedule, onChange: set('schedule'), placeholder: '0 9 * * *' }),
      jsx('div', { className: 'mt-1 text-[0.6875rem] text-(--ui-text-tertiary)', children: 'Cron expression (0 9 * * 1-5), interval (every 2h, 30m), or a one-off time (2026-12-25T09:00:00-05:00).' })] }),
    jsxs('div', { children: [L('Timezone'), jsx(Input, { value: f.timezone, onChange: set('timezone'), placeholder: TZ_HINT }),
      jsx('div', { className: 'mt-1 text-[0.6875rem] text-(--ui-text-tertiary)', children: 'IANA name, e.g. America/New_York. Applies to cron expressions.' })] }),
    jsxs('div', { children: [L('Deliver to'), jsx(Input, { value: f.deliver, onChange: set('deliver'), placeholder: 'origin, local, telegram, …' })] }),
    jsxs('div', { children: [L('Prompt'), jsx(Textarea, { rows: 10, value: f.prompt, onChange: set('prompt') })] }),
    err && jsx('div', { className: 'rounded border border-(--ui-accent) p-2 text-xs', children: err }),
    jsxs('div', { style: { display: 'flex', gap: 8 }, children: [
      jsx(Button, { type: 'button', disabled: busy, onClick: save, children: busy ? 'Saving…' : 'Save' }),
      jsx(Button, { type: 'button', variant: 'ghost', disabled: busy, onClick: onCancel, children: 'Cancel' })
    ] })
  ] })
}

function Detail({ ctx, job, onClose, onChanged }) {
  const [editing, setEditing] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const act = async action => {
    setBusy(true)
    try {
      const res = await host.request('cron.manage', { action, name: job.id, profile: job.profile })
      if (res?.error) throw new Error(res.error)
      host.notify({ kind: 'success', message: `${action === 'remove' ? 'Removed' : action === 'pause' ? 'Paused' : 'Resumed'} “${job.name}”` })
      onChanged()
      if (action === 'remove') onClose()
    } catch (e) {
      host.notifyError(e, `Could not ${action} job`)
    } finally {
      setBusy(false)
    }
  }
  const failing = job.last_status && job.last_status !== 'ok'
  return jsxs('aside', { className: 'flex shrink-0 flex-col gap-3 overflow-auto border-l border-(--ui-stroke-secondary) p-4', style: { width: '22rem' }, children: [
    jsxs('div', { className: 'flex items-start justify-between gap-2', children: [
      jsx('div', { className: 'text-base font-semibold', children: job.name }),
      jsx(Button, { type: 'button', variant: 'ghost', size: 'sm', onClick: onClose, children: '✕' })
    ] }),
    jsxs('div', { className: 'flex flex-wrap gap-1.5', children: [
      jsx(Badge, { children: job.profile }),
      jsx(Badge, { children: job.enabled ? (job.state || 'scheduled') : 'paused' }),
      failing && jsx(Badge, { children: `last: ${job.last_status}` })
    ] }),
    !editing && jsxs('div', { className: 'flex flex-wrap gap-2', children: [
      jsx(Button, { type: 'button', variant: 'outline', disabled: busy, onClick: () => setEditing(true), children: 'Edit' }),
      job.state !== 'completed' && jsx(Button, {
        type: 'button', variant: 'outline', disabled: busy,
        onClick: () => act(job.enabled ? 'pause' : 'resume'), children: job.enabled ? 'Pause' : 'Resume'
      }),
      jsx(Button, { type: 'button', variant: 'outline', disabled: busy, onClick: () => setConfirm(true), children: 'Remove' })
    ] }),
    editing && jsx(EditForm, { ctx, job, onCancel: () => setEditing(false), onSaved: () => { setEditing(false); onChanged() } }),
    !editing && jsx(Field, { label: 'Schedule', children: `${job.schedule}${job.timezone ? ` (${job.timezone})` : ''}` }),
    !editing && jsx(Field, { label: 'Next run', children: fmt(job.next_run_at) }),
    !editing && jsx(Field, { label: 'Last run', children: `${fmt(job.last_run_at)}${job.last_status ? ` · ${job.last_status}` : ''}` }),
    !editing && job.last_error && jsx(Field, { label: 'Last error', children: job.last_error }),
    !editing && jsx(Field, { label: 'Delivers to', children: job.deliver || 'local' }),
    !editing && job.skills?.length > 0 && jsx(Field, { label: 'Skills', children: job.skills.join(', ') }),
    !editing && jsx(Field, { label: 'Prompt', children: jsx('div', { className: 'whitespace-pre-wrap text-(--ui-text-secondary)', style: { maxHeight: '14rem', overflowY: 'auto' }, children: job.prompt || '—' }) }),
    jsx(ConfirmDialog, {
      open: confirm, onClose: () => setConfirm(false), destructive: true,
      title: `Remove “${job.name}”?`, description: 'This deletes the cron job. It cannot be undone.',
      confirmLabel: 'Remove', onConfirm: () => act('remove')
    })
  ] })
}

function Page({ ctx }) {
  const qc = useQueryClient()
  const [view, setView] = useState('month')
  const [anchor, setAnchor] = useState(() => startOfDay(new Date()))
  const [hidden, setHidden] = useState(() => new Set())
  const [selected, setSelected] = useState(null) // `${profile}:${id}`
  const connection = useValue(host.state.connectionId) || 'local'

  const range = useMemo(() => rangeFor(view, anchor), [view, anchor])
  const startISO = range.start.toISOString()
  const endISO = addDays(range.start, range.days).toISOString()

  const q = useQuery({
    queryKey: [ID, connection, startISO, endISO],
    queryFn: () => ctx.rest(`/occurrences?start=${encodeURIComponent(startISO)}&end=${encodeURIComponent(endISO)}`),
    refetchInterval: 30000, retry: false
  })
  const refresh = () => qc.invalidateQueries({ queryKey: [ID] })

  const jobs = q.data?.jobs || []
  const profiles = [...new Set(jobs.map(j => j.profile))]
  const byDay = useMemo(() => bucket(jobs, hidden), [jobs, hidden])
  const selJob = jobs.find(j => `${j.profile}:${j.id}` === selected) || null

  const shift = dir => setAnchor(a => view === 'week' ? addDays(a, 7 * dir) : new Date(a.getFullYear(), a.getMonth() + dir, 1))
  const title = view === 'week'
    ? `${range.start.toLocaleDateString([], { month: 'short', day: 'numeric' })} – ${addDays(range.start, 6).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}`
    : anchor.toLocaleDateString([], { month: 'long', year: 'numeric' })
  const select = job => setSelected(`${job.profile}:${job.id}`)

  let body
  if (q.isPending) body = jsx(Skeleton, { className: 'm-4 h-96' })
  else if (q.isError) {
    body = jsx('div', { className: 'p-6', children: jsx(ErrorState, {
      title: 'Cron Calendar backend unavailable',
      description: 'Enable the plugin on the connected server: hermes plugins enable cron-calendar, then restart the gateway.',
      children: jsx(Button, { type: 'button', variant: 'outline', onClick: () => q.refetch(), children: 'Retry' })
    }) })
  } else if (!jobs.length) body = jsx(EmptyState, { title: 'No cron jobs yet', description: 'Ask Hermes to schedule something and it will appear here.' })
  else {
    body = view === 'week'
      ? jsx(WeekGrid, { range, byDay, selectedId: selected, onSelect: select })
      : jsx(MonthGrid, { range, anchor, byDay, selectedId: selected, onSelect: select, onOpenWeek: d => { setAnchor(d); setView('week') } })
  }

  return jsxs('div', { className: 'flex h-full min-h-0 flex-col', children: [
    jsxs('div', { className: 'flex flex-wrap items-center gap-2 border-b border-(--ui-stroke-secondary) px-4 py-2', children: [
      jsx('div', { className: 'mr-2 text-base font-semibold', children: 'Cron Calendar' }),
      jsx('span', { className: 'text-[0.625rem] text-(--ui-text-quaternary)', children: 'v0.2.1' }),
      jsx(Button, { type: 'button', variant: 'outline', size: 'sm', onClick: () => shift(-1), children: '‹' }),
      jsx(Button, { type: 'button', variant: 'outline', size: 'sm', onClick: () => setAnchor(startOfDay(new Date())), children: 'Today' }),
      jsx(Button, { type: 'button', variant: 'outline', size: 'sm', onClick: () => shift(1), children: '›' }),
      jsx('div', { className: 'min-w-40 text-sm font-medium', children: title }),
      jsx(SegmentedControl, { value: view, onChange: setView, sizing: 'content', options: [{ id: 'month', label: 'Month' }, { id: 'week', label: 'Week' }] }),
      jsx('div', { className: 'ml-auto flex flex-wrap items-center gap-1.5', children: profiles.map(p => {
        const off = hidden.has(p)
        return jsxs('button', {
          type: 'button', title: off ? `Show ${p}` : `Hide ${p}`,
          onClick: () => setHidden(prev => { const n = new Set(prev); n.has(p) ? n.delete(p) : n.add(p); return n }),
          className: cn('flex items-center gap-1 rounded-full border border-(--ui-stroke-secondary) px-2 py-0.5 text-[0.6875rem]', off && 'opacity-40'),
          children: [
            jsx('span', { className: 'inline-block size-2 rounded-full', style: { background: colorOf(p) } }),
            p
          ]
        }, p)
      }) }),
      jsx(Button, { type: 'button', variant: 'ghost', size: 'sm', onClick: refresh, children: '↻' })
    ] }),
    jsxs('div', { className: 'flex min-h-0 flex-1', children: [
      jsx('div', { className: 'min-w-0 flex-1', children: body }),
      selJob && jsx(Detail, { ctx, key: selected, job: selJob, onClose: () => setSelected(null), onChanged: refresh })
    ] })
  ] })
}

export default {
  id: ID,
  name: 'Cron Calendar',
  register(ctx) {
    ctx.registerMany([
      { id: 'page', area: ROUTES_AREA, data: { path: PATH }, render: () => jsx(Page, { ctx }) },
      { id: 'nav', area: SIDEBAR_NAV_AREA, data: { path: PATH, label: 'Cron Calendar', codicon: 'calendar' } },
      { id: 'open', area: PALETTE_AREA, data: { id: 'cron-calendar.open', label: 'Open Cron Calendar', keywords: ['cron', 'schedule', 'calendar', 'jobs'], run: () => host.navigate(PATH) } }
    ])
  }
}
