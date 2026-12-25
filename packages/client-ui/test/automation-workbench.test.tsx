// @vitest-environment happy-dom
import { fixtureEpoch, fixtureDay, fixtureClock } from '../../../test/fixture-values.mjs'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AUTOMATION_PAGE_LIMIT, type Row } from '@agentmux/automation'
import { AutomationWorkbench, type AutomationWorkbenchProps, type AutomationPreview } from '../src/automation'
import { views } from '../src/automation/display'

const minute = 60_000
function rule(name: string, hostId = 'host-a', changes: Partial<Row> = {}): Row {
  return {
    ref: { kind: 'schedule', hostId, scheduleId: name },
    title: name,
    target: { kind: 'agent', id: 'agent-' + name, label: 'Assistant' },
    origin: 'manual',
    state: 'active',
    ruleLabel: 'Every weekday',
    basis: 'version-1',
    actions: ['inspect', 'manage', 'pause'],
    ...changes,
  }
}
const host = (hostId: string, rows: Row[]) => ({
  hostId,
  label: 'Same display name',
  page: { rows, asOf: Date.now(), coverage: [{ source: 'schedule', state: 'complete' as const }] },
})
let root: ReturnType<typeof createRoot>
let container: HTMLDivElement
let props: AutomationWorkbenchProps
function draw() {
  act(() => root.render(<AutomationWorkbench {...props} />))
}
function find(selector: string) {
  return document.querySelector<HTMLElement>(selector)!
}
function all(selector: string) {
  return Array.from(document.querySelectorAll<HTMLElement>(selector))
}
function action(text: string) {
  const button = all('button').find((el) => el.getAttribute('aria-label') === text || el.textContent?.trim() === text)
  if (!button) throw new Error('Missing ' + text)
  return button
}
async function click(el: HTMLElement) {
  await act(async () => {
    el.focus()
    el.click()
  })
}
function key(el: HTMLElement, code: string, options: KeyboardEventInit = {}) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: code, bubbles: true, cancelable: true, ...options }))
  })
}
function filterRules(field: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  props = { hosts: [], onRefresh: vi.fn(), onManage: vi.fn(), onInspect: vi.fn(), onCreate: vi.fn() }
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('routes equal labels and source ids on different hosts to their own original rows', async () => {
  const a = rule('Plan')
  const b = rule('Plan', 'host-b', { last: { kind: 'unknown', at: Date.now() } })
  props.hosts = [host('host-a', [a]), host('host-b', [b])]
  draw()
  expect(all('.aw-rule')).toHaveLength(2)
  expect(all('.aw-rule .aw-identity').map((el) => el.textContent)).toEqual([
    expect.stringContaining('host-a'),
    expect.stringContaining('host-b'),
  ])
  expect(find('.aw-detail')).toBeNull()
  const first = all('.aw-rule')[0]!
  first.focus()
  key(first, 'ArrowDown')
  expect(document.activeElement).toBe(all('.aw-rule')[1])
  await click(document.activeElement as HTMLElement)
  expect(props.onInspect).toHaveBeenCalledWith(b)
  expect(find('.aw-detail').textContent).toContain('Unconfirmed')
  await click(action('Manage at source'))
  expect(props.onManage).toHaveBeenCalledWith(b)
  key(find('.aw-detail button'), 'Escape', { isComposing: true })
  expect(find('.aw-detail')).not.toBeNull()
  key(find('.aw-detail button'), 'Escape')
  expect(find('.aw-detail')).toBeNull()
  await click(action('Schedule message'))
  expect(props.onCreate).toHaveBeenCalledOnce()
})

it('distinguishes returning to a session from closing the entire workspace', async () => {
  props = { ...props, onBack: vi.fn(), onClose: vi.fn() }
  draw()
  await click(action('Back to session'))
  expect(props.onBack).toHaveBeenCalledOnce()
  expect(props.onClose).not.toHaveBeenCalled()
  await click(action('Close'))
  expect(props.onClose).toHaveBeenCalledOnce()
})

it('draws only known future checks, mirrors keyboard focus and preserves simultaneous attention', async () => {
  const now = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(now)
  const due = rule('Soon', 'host-a', { nextEligibleAt: now + 10 * minute, last: { at: now, kind: 'unknown' } })
  const later = rule('Later', 'host-a', { nextEligibleAt: now + 90 * minute })
  props.hosts = [
    host('host-a', [
      later,
      rule('Paused', 'host-a', { state: 'paused', nextEligibleAt: now + minute }),
      rule('Past', 'host-a', { nextEligibleAt: now - minute }),
      rule('Event', 'host-a', {
        ref: { hostId: 'host-a', kind: 'event', homeRef: 'home', subscriptionId: 's', event: 'mention' },
        nextEligibleAt: now + 1,
      }),
      due,
    ]),
  ]
  draw()
  expect(find('.aw-time')).toBeNull()
  await click(action('Show timeline'))
  const stops = all('.aw-stop')
  expect(stops.map((el) => el.querySelector('b')!.textContent)).toEqual(['Soon', 'Later'])
  act(() => stops[0]!.focus())
  expect(find('.aw-time h3').textContent).toContain('10 min away')
  act(() => stops[1]!.focus())
  expect(find('.aw-time h3').textContent).toContain('1 h 30 min away')
  act(() => stops[0]!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
  expect(find('.aw-time h3').textContent).toContain('10 min away')
  act(() => stops[0]!.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })))
  expect(find('.aw-time h3').textContent).toContain('1 h 30 min away')
  act(() => stops[0]!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
  act(() => stops[0]!.focus())
  act(() => stops[1]!.focus())
  expect(find('.aw-time h3').textContent).toContain('1 h 30 min away')
  expect(props.onInspect).not.toHaveBeenCalled()
  const attention = all('button').filter((node) => node.textContent?.startsWith('Needs review'))
  expect(attention).toHaveLength(1)
  expect(attention[0]!.textContent).toContain('1')
  await click(attention[0]!)
  expect(all('.aw-rule')).toHaveLength(1)
  await click(stops[1]!)
  expect(props.onInspect).toHaveBeenCalledWith(later)
  await click(action('Back'))
  await click(action('Hide timeline'))
  expect(all('.aw-rule')).toHaveLength(5)
  expect(find('.aw-time')).toBeNull()
})

it('keeps the time hint mounted while Tab transfers focus within the dialog', async () => {
  props.hosts = [host('host-a', [rule('Soon', 'host-a', { nextEligibleAt: Date.now() + 10 * minute })])]
  draw()
  await click(action('Show timeline'))
  const stop = find('.aw-stop')
  act(() => stop.focus())
  // A modal focus scope can reclaim focus on any node removal between blur and the next focus.
  const mutations = new MutationObserver(() => {})
  mutations.observe(find('.aw-time'), { childList: true, subtree: true })
  try {
    act(() => stop.blur())
    expect(mutations.takeRecords().some((change) => change.removedNodes.length > 0)).toBe(false)
    expect(find('.aw-time h3').textContent).toBe('Upcoming checks')
  } finally {
    mutations.disconnect()
  }
})

it('keeps a single local clock and an explicit scope even without any confirmed checks', async () => {
  props.hosts = [host('host-a', [])]
  draw()
  expect(all('.aw-board time')).toHaveLength(1)
  await click(action('Show timeline'))
  expect(all('.aw-board time')).toHaveLength(1)
  expect(find('.aw-time').textContent).toContain('No upcoming times in this view.')
  expect(all('.aw-stop')).toHaveLength(0)
  props.hosts = [{ hostId: 'host-a', label: 'Station', issue: 'Link unavailable' }]
  draw()
  expect(find('.aw-time').textContent).toContain('No confirmed times in the loaded range.')
  expect(props.onInspect).not.toHaveBeenCalled()
})

it('distinguishes simultaneous checks with the same title and routes each to its own original', async () => {
  const nextEligibleAt = Date.now() + 90 * minute
  const rows = ['first', 'second'].map((id) => rule(id, 'host-a', { title: 'Review', nextEligibleAt }))
  props.hosts = [host('host-a', rows)]
  draw()
  await click(action('Show timeline'))
  const stops = all('.aw-stop')
  expect(stops[0]!.getAttribute('aria-label')).toContain('host-a')
  expect(stops[0]!.textContent).toContain('first')
  expect(stops[1]!.textContent).toContain('second')
  await click(stops[1]!)
  expect(props.onInspect).toHaveBeenCalledExactlyOnceWith(rows[1])
})

it.each([
  ['en', 'Reading rules…', 'No rules yet.', 'Search rules or targets', 'No matching rules.', 'Event', 'Schedule'],
  ['zh-CN', '正在读取规则…', '还没有规则。', '搜索规则或目标', '没有匹配的规则。', '事件规则', '定时安排'],
])('distinguishes mixed rules from schedules in %s', async (locale, loading, empty, search, none, event, schedule) => {
  props.locale = locale
  props.hosts = [{ hostId: 'host-a', label: 'Station', loading: true }]
  draw()
  expect(find('.aw-empty p').textContent).toBe(loading)
  props.hosts = [host('host-a', [])]
  draw()
  expect(find('.aw-empty p').textContent).toBe(empty)
  const mention = rule('Mentions', 'host-a', {
    ref: { kind: 'event', hostId: 'host-a', homeRef: 'home', subscriptionId: 'source', event: 'mention' },
    ruleLabel: 'When mentioned',
  })
  props.hosts = [host('host-a', [rule('Morning'), mention])]
  draw()
  expect(all('.aw-eta small').map(item => item.textContent)).toEqual([schedule, event])
  await click(find('.aw-filter-button'))
  const field = find('input[type=search]') as HTMLInputElement
  expect(field.getAttribute('aria-label')).toBe(search)
  expect(field.placeholder).toBe(search)
  filterRules(field, 'Mentions')
  await click(find('.aw-rule'))
  expect(props.onInspect).toHaveBeenCalledExactlyOnceWith(mention)
  key(find('.aw-detail button'), 'Escape')
  filterRules(field, 'unrelated')
  expect(find('.aw-empty p').textContent).toBe(none)
})

it('keeps the loaded scope explicit and never turns failed coverage into a confirmed empty inventory', async () => {
  props.hosts = [{ hostId: 'disconnected', label: 'Station', issue: 'Link unavailable' }]
  draw()
  expect(find('.aw-empty').textContent).toContain('loaded range')
  expect(find('.aw-empty').textContent).not.toContain('No rules yet')
  await click(find('.aw-coverage'))
  expect(find('.aw-sheet').textContent).toContain('Link unavailable')
  await click(action('Close'))
  const h = host('available', [])
  props = { ...props, hosts: [{ ...h, page: { ...h.page, nextCursor: 'next' } }], onMore: vi.fn() }
  draw()
  await click(action('Load more · Same display name'))
  expect(props.onMore).toHaveBeenCalledWith('available')
})

it('filters by name and host, preserving the query on Escape from an open detail', async () => {
  const a = rule('Alpha')
  const b = rule('Beta', 'host-b')
  props.hosts = [host('host-a', [a]), host('host-b', [b])]
  draw()
  await click(action('Search and filter'))
  const input = find('input[type=search]') as HTMLInputElement
  filterRules(input, 'beta')
  expect(all('.aw-rule')).toHaveLength(1)
  await click(find('.aw-rule'))
  expect(props.onInspect).toHaveBeenCalledWith(b)
  key(find('.aw-detail button'), 'Escape')
  expect(input.value).toBe('beta')
  await click(action('Clear all'))
  await click(action('Host'))
  await click(find('.aw-filter-options [data-value="host-a"]'))
  expect(all('.aw-rule')).toHaveLength(1)
  expect(find('.aw-rule').textContent).toContain('Alpha')
})

function batch(rows: Row[]) {
  const plan: AutomationPreview = {
    id: 'original',
    action: 'pause',
    items: rows.map((row, index) => ({ row, ready: index === 0, ...(index && { reason: 'Managed by Goal' }) })),
  }
  const preview = vi.fn(async () => plan)
  const apply = vi.fn(async () => {
    throw new Error('Lost response')
  })
  const inspect = vi.fn(async () => ({
    id: 'original',
    action: 'pause' as const,
    items: rows.map((row) => ({ row, status: 'confirmed' as const })),
  }))
  return { preview, apply, inspect, plan }
}

it('freezes selection before updates, confirms exactly one plan and checks lost responses without replay', async () => {
  const rows = [rule('Release'), rule('Goal', 'host-a', { origin: 'goal' })]
  const controller = batch(rows)
  props = { ...props, hosts: [host('host-a', rows)], batch: controller }
  draw()
  await click(action('Batch actions'))
  await click(action('Select all'))
  props.hosts = [host('host-a', [...rows, rule('New unrelated rule')])]
  draw()
  await click(action('Preview · 2'))
  expect(controller.preview).toHaveBeenCalledWith('pause', rows)
  expect(find('.aw-sheet').textContent).toContain('Managed by Goal')
  expect(controller.apply).not.toHaveBeenCalled()
  await click(action('Pause future checks · 1'))
  expect(controller.apply).toHaveBeenCalledWith(controller.plan)
  expect(find('.aw-sheet').textContent).toContain('Lost response')
  await click(action('Check request'))
  expect(controller.inspect).toHaveBeenCalledWith('original')
  expect(controller.apply).toHaveBeenCalledOnce()
  expect(find('.aw-sheet').textContent).toContain('Confirmed')
})

it('returns to the original selection when the journal rejects before dispatch', async () => {
  const rows = [rule('Release')]
  const controller = batch(rows)
  controller.apply.mockRejectedValueOnce(Object.assign(new Error('Could not save'), { undispatched: true }))
  props = { ...props, hosts: [host('host-a', rows)], batch: controller }
  draw()
  await click(action('Batch actions'))
  await click(action('Select all'))
  await click(action('Preview · 1'))
  await click(action('Pause future checks · 1'))
  expect(find('[role=alert]').textContent).toContain('Could not save')
  expect(find('.aw-sheet').textContent).not.toContain('Check request')
  await click(action('Preview · 1'))
  expect(controller.preview).toHaveBeenCalledTimes(2)
  expect(controller.apply).toHaveBeenCalledOnce()
  expect(controller.inspect).not.toHaveBeenCalled()
})

it('can reconcile a retained request from history without creating a plan or applying again', async () => {
  const row = rule('Release')
  const controller = batch([row])
  props.batch = { ...controller, receipts: [{ id: 'original', action: 'pause', items: [{ row, status: 'pending' }] }] }
  draw()
  await click(action('Batches 1'))
  await click(find('.aw-items button'))
  await click(action('Check request · 1'))
  expect(controller.inspect).toHaveBeenCalledWith('original')
  expect(find('.aw-sheet').textContent).toContain('Confirmed')
  expect(controller.preview).not.toHaveBeenCalled()
  expect(controller.apply).not.toHaveBeenCalled()
})

it('shows a controller refusal without resubmitting an expired preview on dismissal', async () => {
  const rows = [rule('Release')]
  const controller = batch(rows)
  controller.apply.mockRejectedValueOnce(Object.assign(new Error('Preview expired'), { undispatched: true }))
  props = { ...props, hosts: [host('host-a', rows)], batch: controller }
  draw()
  await click(action('Batch actions'))
  await click(action('Select all'))
  await click(action('Preview · 1'))
  await click(action('Pause future checks · 1'))
  expect(find('[role=alert]').textContent).toContain('expired')
  await click(action('Close'))
  expect(controller.apply).toHaveBeenCalledExactlyOnceWith(controller.plan)
  expect(controller.inspect).not.toHaveBeenCalled()
})

it('bounds projection by loaded rows and reads no source while switching views', async () => {
  let reads = 0
  const now = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(now)
  const rows = Array.from({ length: AUTOMATION_PAGE_LIMIT }, (_, i) => ({
    ...rule('Rule ' + i, 'host-a', {
      nextEligibleAt: now + (i + 1) * minute,
      last: { kind: 'delivered', at: now - i * minute },
    }),
    get ruleLabel() {
      reads++
      return 'Every weekday'
    },
  }))
  const projection = views(rows, Date.now())
  expect(projection.upcoming).toEqual(rows)
  props.hosts = [host('host-a', rows)]
  draw()
  expect(reads).toBeGreaterThan(0)
  reads = 0
  await click(action('Upcoming'))
  await click(action('Recent'))
  expect(reads).toBe(0)
  expect(all('.aw-rule')).toHaveLength(AUTOMATION_PAGE_LIMIT)
  expect(props.onRefresh).not.toHaveBeenCalled()
  expect(props.onInspect).not.toHaveBeenCalled()
  expect(props.onManage).not.toHaveBeenCalled()
})

it('shows first preparation and clock issues separately from occurrence history', async () => {
  const held = rule('Waiting', 'host-a', { state: 'paused', issue: 'preparation-unconfirmed' })
  const invalid = rule('Clock', 'host-a', {
    ref: { kind: 'progress', hostId: 'host-a', agentId: 'agent', loopId: 'loop' },
    issue: 'invalid-time',
  })
  const manual = rule('Manual', 'host-a', { state: 'paused' })
  props.hosts = [host('host-a', [held, invalid, manual])]
  draw()
  expect(views([held, invalid, manual], Date.now()).attention).toEqual([held, invalid])
  expect(views([held, invalid, manual], Date.now()).latest).toEqual([])
  const [first, second] = all('.aw-rule')
  expect(first!.textContent).toContain('Preparation unconfirmed')
  expect(first!.textContent).not.toContain('Last ·')
  expect(second!.textContent).toContain('Check timing')
  await click(first!)
  expect(find('.aw-detail').textContent).toContain('Preparation unconfirmed')
  expect(find('.aw-detail').textContent).toContain('No record')
})

it('filters actual recipients without confusing Mote ownership, labels, or replacement connections', async () => {
  const original = rule('Original', 'peer', { target: { kind: 'agent', id: 'one', label: 'Alex' }, homeRef: 'home' })
  const other = rule('Other', 'peer', { target: { kind: 'agent', id: 'two', label: 'Alex' } })
  const mote = rule('Mote rule', 'peer', { target: { kind: 'mote', id: 'home', label: 'Studio' }, homeRef: 'home' })
  const remote = host('peer', [original, other, mote])
  props.hosts = [{ ...remote, connectionKey: 'a' }]
  draw()
  const items = () => all('.aw-directory [data-level=item]')
  const initial = find('.aw-directory button')
  initial.focus()
  key(initial, 'ArrowDown', { isComposing: true })
  expect(document.activeElement).toBe(initial)
  key(initial, 'End')
  expect(document.activeElement).toBe(items()[2])
  expect(all('.aw-rule')).toHaveLength(3)
  expect(items()[0]!.textContent).toContain('one')
  expect(items()[1]!.textContent).toContain('two')
  await click(items()[0]!)
  await click(find('.aw-rule'))
  expect(props.onInspect).toHaveBeenCalledWith(original)
  await click(items()[2]!)
  expect(find('.aw-detail')).toBeNull()
  expect(all('.aw-rule')).toHaveLength(1)
  expect(find('.aw-rule').textContent).toContain('Mote rule')
  await click(action('Schedule message'))
  expect(props.onCreate).toHaveBeenCalledWith(mote)
  props.hosts = [{ ...remote, connectionKey: 'replacement' }]
  draw()
  expect(all('.aw-rule')).toHaveLength(0)
  expect(find('.aw-directory').textContent).toContain('Target unavailable')
  await click(find('.aw-directory button'))
  expect(all('.aw-rule')).toHaveLength(3)
  expect(props.onRefresh).not.toHaveBeenCalled()
})

it.each(['online', 'disconnected', 'replaced', 'removed'])(
  'keeps the recipient on another host excluded when the original is %s',
  async (mode) => {
    const peer = { ...host('peer', [rule('Peer task', 'peer')]), connectionKey: 'first' }
    const local = host('local', [rule('Local task', 'local')])
    props.hosts = [peer, local]
    props.onMore = vi.fn()
    draw()
    await click(find('.aw-directory [data-level=item]'))
    expect(find('.aw-rule').textContent).toContain('Peer task')
    if (mode === 'removed') props.hosts = [local]
    if (mode === 'disconnected') props.hosts = [{ hostId: 'peer', label: peer.label, issue: 'Offline' }, local]
    if (mode === 'replaced') props.hosts = [{ ...peer, connectionKey: 'second' }, local]
    draw()
    if (mode !== 'online') expect(all('.aw-rule')).toHaveLength(0)
    await click(action('Search and filter'))
    await click(action('Host'))
    const chooseHost = (id: string) => click(find('.aw-filter-options [data-value="' + id + '"]'))
    if (mode === 'replaced') {
      await chooseHost('peer')
      expect(all('.aw-rule')).toHaveLength(0)
      await chooseHost('peer')
    }
    await chooseHost('local')
    expect(all('.aw-rule')).toHaveLength(0)
    expect(find('.aw-excluded').textContent).toContain('outside these hosts')
    await click(action('Schedule message'))
    expect(props.onCreate).toHaveBeenCalledExactlyOnceWith(undefined)
    await click(find('.aw-directory [data-level=all]'))
    expect(all('.aw-rule')).toHaveLength(1)
    expect(find('.aw-rule').textContent).toContain('Local task')
    expect(props.onRefresh).not.toHaveBeenCalled()
    expect(props.onMore).not.toHaveBeenCalled()
  }
)

it('groups timed rows by next local day and keeps undated and paused rules out of the date filter', async () => {
  const year = new Date().getFullYear()
  const noon = new Date(year, 3, 8, 12).valueOf()
  const later = rule('Later', 'a', { nextEligibleAt: noon + 86400000 })
  const first = rule('First', 'a', { nextEligibleAt: noon })
  props.hosts = [host('a', [later, rule('Paused', 'a', { state: 'paused', nextEligibleAt: noon }), first])]
  draw()
  const rows = all('.aw-rule')
  expect(rows.map((row) => row.querySelector('strong')!.textContent)).toEqual(['First', 'Later', 'Paused'])
  expect(all('.aw-day')).toHaveLength(3)
  rows[0]!.focus()
  key(rows[0]!, 'ArrowDown')
  expect(document.activeElement).toBe(rows[1])
  await click(action('Search and filter'))
  const day = find('input[type=date]') as HTMLInputElement
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(day, year + '-04-08')
    day.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(all('.aw-rule')).toHaveLength(1)
  expect(find('.aw-rule').textContent).toContain('First')
  await click(action('Clear all'))
  expect(all('.aw-rule')).toHaveLength(3)
})

it('uses the loaded selection only for batches and extends a selected target as pages arrive', async () => {
  const alpha = rule('First')
  const beta = rule('Second')
  const one = host('host-a', [alpha, beta])
  const controller = batch([alpha, beta])
  props = {
    ...props,
    hosts: [{ ...one, page: { ...one.page, nextCursor: 'next' } }],
    batch: controller,
    onMore: vi.fn(),
  }
  draw()
  await click(find('.aw-directory [data-level=item]'))
  expect(find('.aw-directory').textContent).toContain('loaded range')
  await click(action('Load more · Same display name'))
  expect(props.onMore).toHaveBeenCalledWith('host-a')
  props.hosts = [host('host-a', [alpha, beta, rule('Third', 'host-a', { target: alpha.target })])]
  draw()
  expect(all('.aw-rule')).toHaveLength(2)
  await click(action('Batch actions'))
  const preview = find('.aw-sheet').textContent
  expect(preview).toContain('First')
  expect(preview).toContain('Third')
  expect(preview).not.toContain('Second')
})

it('clears a search without silently expanding the selected recipient or the batch scope', async () => {
  props.hosts = [host('host-a', [rule('Alpha'), rule('Beta')])]
  draw()
  await click(find('.aw-directory [data-level=item]'))
  await click(action('Search and filter'))
  const search = find('input[type=search]') as HTMLInputElement
  filterRules(search, 'alpha')
  await click(action('Search and filter'))
  await click(action('Clear Search'))
  expect(all('.aw-rule')).toHaveLength(1)
  expect(find('.aw-rule').textContent).toContain('Alpha')
  await click(find('.aw-directory button'))
  expect(all('.aw-rule')).toHaveLength(2)
})

it('keeps identical public titles distinguishable in the list, batch and frozen confirmation', async () => {
  const a = rule('Weekly review')
  const b = { ...a, ref: { ...a.ref, kind: 'schedule' as const, scheduleId: 'other-schedule' } }
  const controller = batch([a, b])
  props = { ...props, hosts: [host('host-a', [a, b])], batch: controller }
  draw()
  expect(all('.aw-rule')[1]!.textContent).toContain('other-schedule')
  await click(action('Batch actions'))
  expect(all('.aw-item')[1]!.textContent).toContain('other-schedule')
  await click(action('Select all'))
  await click(action('Preview · 2'))
  expect(all('.aw-item')[1]!.textContent).toContain('other-schedule')
  expect(controller.apply).not.toHaveBeenCalled()
})

it('keeps a saved Host filter pinned after use, across a replacement and return of its original Runtime', async () => {
  const target = (owner: string) => ({
    ...host('studio', [rule('From ' + owner, 'studio')]), ownerRuntimeId: owner, connectionKey: owner + '-connection',
  })
  const original = { hostId: 'studio', owner: 'alpha', kind: '', query: '', role: '', target: '' } as const
  props.hosts = [target('alpha')]
  props.renderCalendar = ({ rows }) => <output>{rows.map(row => row.title)}</output>
  props.renderSavedFilters = ({ value, available, onApply }) => <>
    <button disabled={!available(original)} onClick={() => onApply(original)}>Apply studio</button>
    <button disabled={!available(value)}>Save again</button>
  </>
  draw()
  await click(find('.aw-filter-button'))
  await click(action('Apply studio'))
  expect(find('output').textContent).toBe('From alpha')
  props.hosts = [target('beta')]
  draw()
  expect(find('output').textContent).toBe('')
  expect(container.textContent).toContain('Original host unavailable')
  await click(find('.aw-filter-button'))
  expect(action('Save again').hasAttribute('disabled')).toBe(true)
  expect(action('Apply studio').hasAttribute('disabled')).toBe(true)
  props.hosts = [target('alpha')]
  draw()
  expect(find('output').textContent).toBe('From alpha')
  props.hosts = [target('beta')]
  draw()
  await click(action('Clear all'))
  expect(find('output').textContent).toBe('From beta')
})

it('resolves an exact local saved target without a remote runtime and does not keep the window generation', async () => {
  const local = host('local', [rule('One', 'local'), rule('Two', 'local')])
  props.hosts = [{ ...local, connectionKey: 'window-one' }]
  props.renderCalendar = ({ rows }) => <output>{rows.map(row => row.title)}</output>
  let bookmark: import('../src/automation').AutomationFilters | undefined
  props.renderSavedFilters = ({ value, available, onApply }) =>
    <button disabled={!available(bookmark ?? value)} onClick={() => {
      if (bookmark) onApply(bookmark)
      else bookmark = value
    }}>Bookmark</button>
  draw()
  await click(find('.aw-directory button[title^="Assistant"]'))
  await click(find('.aw-filter-button'))
  await click(action('Bookmark'))
  expect(bookmark?.target).not.toContain('window-one')
  await click(find('.aw-directory button[title="All targets"]'))
  props.hosts = [{ ...local, connectionKey: 'window-two' }]
  draw()
  await click(action('Bookmark'))
  expect(find('output').textContent).toBe('One')
  expect(props.onManage).not.toHaveBeenCalled()
})

it('keeps day headings and the date picker in the selected display zone across midnight', async () => {
  props.calendarTimeZone = 'Pacific/Kiritimati'
  const at = fixtureEpoch(20816, 36000)
  props.hosts = [host('host-a', [
    rule('Before', 'host-a', { nextEligibleAt: at - minute }),
    rule('After', 'host-a', { nextEligibleAt: at }),
  ])]
  draw()
  expect(all('.aw-day')).toHaveLength(2)
  await click(find('.aw-filter-button'))
  filterRules(find('input[type=date]') as HTMLInputElement, fixtureDay(20817))
  expect(all('.aw-rule')).toHaveLength(1)
  expect(find('.aw-rule').textContent).toContain('After')
})

it('toggles individual same-name recipients without choosing a default action target or widening batches', async () => {
  const rows = ['One', 'Two', 'Three'].map(title => rule(title))
  props.hosts = [host('host-a', rows)]
  props.batch = batch(rows.slice(0, 2))
  draw()
  const recipients = all('.aw-directory [data-level=item]')
  await click(find('.aw-target-menu'))
  await click(find('.aw-multi-toggle'))
  await click(recipients[0]!)
  key(recipients[0]!, 'ArrowDown')
  expect(document.activeElement).toBe(recipients[1])
  await click(recipients[1]!)
  expect(all('.aw-directory [aria-pressed=true]')).toEqual(recipients.slice(0, 2))
  expect(all('.aw-rule').map(el => el.querySelector('strong')?.textContent)).toEqual(['One', 'Two'])
  expect(find('.aw-target-menu').textContent).toContain('+1')
  key(recipients[1]!, 'Escape')
  expect(document.activeElement).toBe(find('.aw-target-menu'))
  expect(find('.aw-target-menu').getAttribute('aria-expanded')).toBe('false')
  await click(action('Schedule message'))
  expect(props.onCreate).toHaveBeenCalledExactlyOnceWith(undefined)
  await click(action('Batch actions'))
  expect(find('.aw-sheet').textContent).toContain('One')
  expect(find('.aw-sheet').textContent).toContain('Two')
  expect(find('.aw-sheet').textContent).not.toContain('Three')
  await click(action('Close'))
  await click(recipients[0]!)
  expect(find('.aw-rule').textContent).toContain('Two')
  expect(all('.aw-rule')).toHaveLength(1)
  await click(action('Search and filter'))
  await click(action('Clear all'))
  expect(all('.aw-rule')).toHaveLength(3)
})

async function selectFilter(label: string, ...values: string[]) {
  await click(action(label))
  const option = (id: string) => find('.aw-filter-options [role=option][data-value="' + id + '"]')
  for (const id of values) {
    key(option(id), 'Enter')
    expect(option(id).getAttribute('aria-selected')).toBe('true')
  }
  key(option(values[0]!), 'Escape')
  expect(find('.aw-filter-options')).toBeNull()
  expect(find('.aw-filters')).not.toBeNull()
}

it('combines hosts and types by union within a group, intersection across groups, with nested Escape', async () => {
  const rules = (id: string) => [
    rule(id + ' schedule', id), rule(id + ' care', id, { origin: 'heartbeat' }),
    rule(id + ' check', id, { origin: 'goal', goalId: 'original' }),
  ]
  props.hosts = ['local', 'studio', 'lab'].map(id => host(id, rules(id)))
  props.renderCalendar = ({ rows, typeFilters }) => <output data-types={typeFilters?.join('/')}>{rows.map(row => row.title).join(', ')}</output>
  draw()
  await click(action('Search and filter'))
  await selectFilter('Host', 'studio', 'local')
  await selectFilter('Type', 'heartbeat', 'schedule')
  expect(find('output').textContent).toBe('local schedule, local care, studio schedule, studio care')
  expect(find('output').getAttribute('data-types')).toBe('heartbeat/schedule')
  await click(action('Clear all'))
  expect(find('output').textContent).toContain('lab check')
  await selectFilter('Type', 'goal', 'progress')
  expect(find('.aw-tabs [data-view=checks]').getAttribute('aria-pressed')).toBe('true')
  expect(all('.aw-rule')).toHaveLength(3)
  await selectFilter('Type', 'schedule')
  expect(find('.aw-tabs [data-view=checks]').getAttribute('aria-pressed')).toBe('true')
  expect(all('.aw-rule')).toHaveLength(3)
  await click(action('Team calendar'))
  expect(find('output').getAttribute('data-types')).toBe('goal/progress/schedule')
  expect(find('output').textContent).toContain('studio schedule')
  expect(find('output').textContent).not.toContain('care')
  expect(props.onRefresh).not.toHaveBeenCalled()
})

it('keeps explicit type filters when moving between the calendar, checks, and rules', async () => {
  props.hosts = [host('local', [rule('Plan', 'local'), rule('Goal', 'local', { origin: 'goal', goalId: 'goal' })])]
  props.renderCalendar = ({ rows, onViewRules, onViewChecks }) => <>
    <output>{rows.map(row => row.title).join(', ')}</output>
    <button onClick={() => onViewRules()}>View rules</button>
    <button onClick={onViewChecks}>Next checks</button>
  </>
  draw()
  await click(action('Search and filter'))
  await selectFilter('Type', 'goal')
  expect(find('.aw-rule').textContent).toContain('Goal')
  await click(action('Team calendar'))
  expect(find('output').textContent).toBe('Goal')
  await click(action('View rules'))
  expect(all('.aw-rule')).toHaveLength(1)
  expect(find('.aw-rule').textContent).toContain('Goal')
  await click(action('Checks'))
  await selectFilter('Type', '')
  await selectFilter('Type', 'schedule')
  expect(find('output').textContent).toBe('Plan')
  for (const entry of ['Checks', 'Next checks']) {
    await click(action(entry))
    expect(all('.aw-rule')).toHaveLength(0)
    await click(action('View team calendar'))
    expect(document.activeElement).toBe(action('Team calendar'))
    expect(find('output').textContent).toBe('Plan')
  }
  expect(props.onRefresh).not.toHaveBeenCalled()
})

it('keeps review and batch candidates restricted when selecting a recipient', async () => {
  const pending = rule('Pending', 'local', { inputUnconfirmed: true })
  const other = rule('Other', 'local', { inputUnconfirmed: true })
  const normal = rule('Ordinary', 'local', { target: pending.target })
  props.hosts = [host('local', [pending, normal, other])]
  props.batch = batch([pending, normal, other])
  draw()
  await click(find('.aw-tabs [data-view=attention]'))
  await click(find('.aw-directory [data-level=item]'))
  expect(find('.aw-tabs [data-view=attention]').getAttribute('aria-pressed')).toBe('true')
  expect(all('.aw-rule')).toHaveLength(1)
  await click(action('Batch actions'))
  expect(find('.aw-sheet').textContent).toContain('Pending')
  expect(find('.aw-sheet').textContent).not.toMatch(/Ordinary|Other/)
})

it('restores mixed saved types without jumping away from checks or omitting schedules on return', async () => {
  const plan = rule('Plan', 'local')
  const goal = rule('Goal', 'local', { origin: 'goal', goalId: 'goal' })
  props.hosts = [host('local', [plan, goal, rule('Care', 'local', { origin: 'heartbeat' })])]
  props.renderCalendar = ({ rows }) => <output>{rows.map(row => row.title).join(', ')}</output>
  props.renderSavedFilters = ({ onApply }) =>
    <button onClick={() => onApply({ hostId: '', kind: 'goal', query: '', role: '', target: '',
      more: { kinds: ['schedule'], hosts: [], roles: [], targets: [] },
    })}>Restore team</button>
  draw()
  await click(action('Checks'))
  await click(action('Search and filter'))
  await click(action('Restore team'))
  expect(document.activeElement).toBe(action('Search and filter'))
  expect(all('.aw-rule')).toHaveLength(1)
  expect(find('.aw-rule').textContent).toContain('Goal')
  await click(action('Team calendar'))
  expect(find('output').textContent).toBe('Plan, Goal')
})

it('keeps rule purpose and original recipient accessible when arrows cross check groups', async () => {
  const hostId = 'local'
  const loop = rule('Proceed', hostId, { ref: { kind: 'progress', hostId, agentId: 'agent', loopId: 'original' } })
  const goal = { ...loop, origin: 'goal' as const, goalId: 'goal', title: 'Check plan',
    ref: { kind: 'progress' as const, hostId, agentId: 'agent', loopId: 'goal' } }
  const recorded = rule('Observe', hostId, { ref: { kind: 'recording', hostId, homeRef: 'home', subscriptionId: 'source' } })
  props.hosts = [host(hostId, [loop, goal, recorded])]
  props.renderCalendar = () => null
  props.renderAgentLink = row => <button>{row.target.label}</button>
  draw()
  await click(action('Checks'))
  const [first, second, third] = all('.aw-rule')
  first!.focus()
  expect(first!.getAttribute('aria-description')).toMatch(/Assistant.*Goal loop/)
  key(first!, 'ArrowDown')
  expect(document.activeElement).toBe(second)
  expect(second!.getAttribute('aria-description')).toMatch(/Assistant.*Continuous/)
  key(second!, 'ArrowDown')
  expect(document.activeElement).toBe(third)
  expect(third!.textContent).toContain('Recording')
  expect(props.onInspect).not.toHaveBeenCalled()
})

it('edits a collapsed group in place and clears only that group, preserving the recipient', async () => {
  const date = fixtureEpoch(22281, 32400)
  const first = rule('Publish', 'local', { nextEligibleAt: date })
  const later = rule('Publish later', 'local', { target: first.target, nextEligibleAt: date + 86400000 })
  props.hosts = [host('local', [first, later, rule('Publish other', 'local', { nextEligibleAt: date })])]
  props.calendarTimeZone = 'UTC'
  props.renderCalendar = ({ rows }) => <output>{rows.map(row => row.title).join(', ')}</output>
  draw()
  await click(find('.aw-tabs [data-view=all]'))
  await click(find('.aw-directory [data-level=item]'))
  await click(action('Search and filter'))
  filterRules(find('input[type=search]') as HTMLInputElement, 'Publish')
  filterRules(find('input[type=date]') as HTMLInputElement, fixtureDay(22281))
  await selectFilter('Host', 'local')
  await selectFilter('Type', 'schedule')
  await selectFilter('Target role', 'receiver')
  await click(action('Search and filter'))
  const edit = (group: string) => click(find('[data-filter=' + group + '] .aw-filter-edit'))
  for (const [group, label] of [['kind', 'Type'], ['role', 'Target role'], ['host', 'Host']] as const) {
    await edit(group)
    const menu = find('.aw-filter-options')
    expect(menu.contains(document.activeElement)).toBe(true)
    key(document.activeElement as HTMLElement, 'Escape')
    expect(find('.aw-filter-options')).toBeNull()
    await vi.waitFor(() => expect(document.activeElement).toBe(action(label)))
    key(document.activeElement as HTMLElement, 'Escape')
    expect(document.activeElement).toBe(action('Search and filter'))
    expect(all('.aw-active-filter')).toHaveLength(5)
  }
  await edit('query')
  expect(document.activeElement).toBe(find('input[type=search]'))
  await click(action('Search and filter'))
  await click(action('Team calendar'))
  expect(find('output').textContent).toBe('Publish, Publish later')
  expect(find('.aw-tabs [data-view=all] small').textContent).toBe('1')
  expect(all('.aw-active-filter')).toHaveLength(4)
  await click(find('.aw-tabs [data-view=all]'))
  await edit('day')
  expect(document.activeElement).toBe(find('input[type=date]'))
  key(document.activeElement as HTMLElement, 'Escape')
  for (const group of ['query', 'host', 'kind', 'role', 'day']) {
    expect(all('.aw-rule')).toHaveLength(1)
    await click(find('[data-filter=' + group + '] .aw-filter-clear'))
    expect(find('[data-filter=' + group + ']')).toBeNull()
    expect(document.activeElement).toBe(action('Search and filter'))
  }
  expect(all('.aw-rule')).toHaveLength(2)
  expect(find('.aw-results').textContent).not.toContain('Publish other')
  expect(props.onRefresh).not.toHaveBeenCalled()
})

it('previews the dated rule counts from calendar and checks, then opens undated events without widening the target', async () => {
  const date = fixtureEpoch(22281, 32400)
  const first = rule('Review', 'local', { nextEligibleAt: date, inputUnconfirmed: true })
  const { target } = first
  const event = rule('Team mention', 'local', {
    target, origin: 'subscription',
    ref: { kind: 'event', hostId: 'local', homeRef: 'home', subscriptionId: 'team', event: 'mention' },
  })
  props.hosts = [host('local', [
    first, rule('Ordinary', 'local', { target, nextEligibleAt: date }),
    rule('Later', 'local', { target, nextEligibleAt: date + 86400000, inputUnconfirmed: true }), event,
    rule('Other mention', 'local', { origin: 'subscription',
      ref: { kind: 'event', hostId: 'local', homeRef: 'home', subscriptionId: 'other', event: 'mention' } }),
  ])]
  props.calendarTimeZone = 'UTC'
  props.renderCalendar = ({ rows, onViewRules }) =>
    <button onClick={() => onViewRules('event')}>Events {rows.filter(row => row.ref.kind === 'event').length}</button>
  draw()
  await click(find('.aw-directory [data-level=item]'))
  await click(find('.aw-tabs [data-view=all]'))
  await click(action('Search and filter'))
  filterRules(find('input[type=date]') as HTMLInputElement, fixtureDay(22281))
  await click(action('Search and filter'))
  for (const [view, list, count] of [['Team calendar', 'all', 2], ['Checks', 'attention', 1]] as const) {
    await click(action(view))
    const tab = find('.aw-tabs [data-view=' + list + ']')
    expect(tab.querySelector('small')?.textContent).toBe(String(count))
    await click(tab)
    expect(all('.aw-rule')).toHaveLength(count)
    expect(find('.aw-results').textContent).not.toContain('Later')
  }
  await click(action('Team calendar'))
  await click(action('Events 1'))
  expect(find('[data-filter=day]')).toBeNull()
  expect(all('.aw-rule')).toHaveLength(1)
  expect(find('.aw-rule').textContent).toContain('Team mention')
  expect(props.onRefresh).not.toHaveBeenCalled()
})

it('formats elapsed intervals exactly without rewriting calendar, event or unfamiliar labels', () => {
  const hostId = 'local'
  const rows = [
    rule('Pulse', hostId, { origin: 'heartbeat', ruleLabel: '1440 min' }),
    rule('Continue', hostId, { ref: { kind: 'progress', hostId, agentId: 'a', loopId: 'loop' }, ruleLabel: '90 min' }),
    rule('Original', hostId, { ref: { kind: 'legacy', hostId, scopeRef: 'session', sourceRef: 'legacy' },
      target: { kind: 'legacy', id: 'session', label: 'Session' }, ruleLabel: '120 min' }),
    rule('Precise', hostId, { ruleLabel: '3600.001 s' }),
    rule('Weekly', hostId, { ruleLabel: `weekly Fri ${fixtureClock(9, 0)} UTC` }),
    rule('Custom', hostId, { ruleLabel: '90 min after approval' }),
    rule('Subscription', hostId, { ref: { kind: 'event', hostId, homeRef: 'team', subscriptionId: 'custom', event: '120 min' },
      ruleLabel: '120 min' }),
  ]
  props.hosts = [host(hostId, rows)]
  draw()
  expect(all('.aw-rule .aw-identity').map(el => el.textContent?.split(' · ').at(-1))).toEqual([
    '24 h', '1 h 30 min', '2 h', '1 h 0.001 s', `weekly Fri ${fixtureClock(9, 0)} UTC`, '90 min after approval', '120 min',
  ])
})

it('finds the original one-shot rule by both labels and keeps its trigger intact through batch preview', async () => {
  const original = 'once · 151526.329 s'
  const formatted = 'once · 42 h 5 min 26.329 s'
  const once = rule('Release', 'local', { ruleLabel: original })
  const controller = batch([once])
  props.hosts = [host('local', [once, rule('Unrelated', 'local')])]
  props.batch = controller
  draw()
  await click(action('Search and filter'))
  for (const label of [original, formatted]) {
    filterRules(find('input[type=search]') as HTMLInputElement, label)
    expect(all('.aw-rule')).toHaveLength(1)
    expect(find('.aw-identity').textContent).toContain(formatted)
    expect(find('.aw-rule').title).toContain(formatted)
  }
  await click(find('.aw-rule'))
  expect(find('.aw-detail dd').textContent).toBe(formatted)
  key(find('.aw-detail button'), 'Escape')
  await click(action('Batch actions'))
  expect(find('.aw-item').textContent).toContain(formatted)
  await click(action('Select all'))
  await click(action('Preview · 1'))
  expect(controller.preview).toHaveBeenCalledWith('pause', [once])
  expect(once.ruleLabel).toBe(original)
  expect(controller.apply).not.toHaveBeenCalled()
})
