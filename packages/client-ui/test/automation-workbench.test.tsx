// @vitest-environment happy-dom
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
  await click(action('New schedule'))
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
  const stops = all('.aw-stop')
  expect(stops.map((el) => el.querySelector('b')!.textContent)).toEqual(['Soon', 'Later'])
  act(() => stops[0]!.focus())
  expect(find('.aw-upcoming h3').textContent).toContain('10 min away')
  expect(find('.aw-orbit circle[pathLength]').getAttribute('stroke-dasharray')).toBe('10 60')
  act(() => stops[1]!.focus())
  expect(find('.aw-orbit circle[pathLength]')).toBeNull()
  expect(props.onInspect).not.toHaveBeenCalled()
  await click(find('.aw-review'))
  expect(all('.aw-rule')).toHaveLength(1)
  await click(stops[1]!)
  expect(props.onInspect).toHaveBeenCalledWith(later)
  await click(action('Back'))
  await click(action('Hide timeline'))
  expect(all('.aw-rule')).toHaveLength(5)
  expect(find('.aw-time')).toBeNull()
})

it('keeps the loaded scope explicit and never turns failed coverage into a confirmed empty inventory', async () => {
  props.hosts = [{ hostId: 'disconnected', label: 'Station', issue: 'Link unavailable' }]
  draw()
  expect(find('.aw-empty').textContent).toContain('loaded range')
  expect(find('.aw-empty').textContent).not.toContain('No schedules yet')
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
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'beta')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(all('.aw-rule')).toHaveLength(1)
  await click(find('.aw-rule'))
  expect(props.onInspect).toHaveBeenCalledWith(b)
  key(find('.aw-detail button'), 'Escape')
  expect(input.value).toBe('beta')
  await click(action('Clear'))
  const select = find('select') as HTMLSelectElement
  act(() => {
    select.value = 'host-a'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(all('.aw-rule')).toHaveLength(1)
  expect(find('.aw-rule').textContent).toContain('Alpha')
})

function batch(rows: Row[]) {
  const plan: AutomationPreview = {
    id: 'original',
    action: 'pause',
    expiresAt: Date.now() + minute,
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

it('rejects expired previews and does not apply on dismissal', async () => {
  const rows = [rule('Release')]
  const controller = batch(rows)
  controller.plan.expiresAt = Date.now() - 1
  props = { ...props, hosts: [host('host-a', rows)], batch: controller }
  draw()
  await click(action('Batch actions'))
  await click(action('Select all'))
  await click(action('Preview · 1'))
  await click(action('Pause future checks · 1'))
  expect(find('[role=alert]').textContent).toContain('expired')
  await click(action('Close'))
  expect(controller.apply).not.toHaveBeenCalled()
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
  const invalid = rule('Clock', 'host-a', { issue: 'invalid-time' })
  const manual = rule('Manual', 'host-a', { state: 'paused' })
  props.hosts = [host('host-a', [held, invalid, manual])]
  draw()
  expect(views([held, invalid, manual], Date.now()).attention).toEqual([held, invalid])
  expect(views([held, invalid, manual], Date.now()).latest).toEqual([])
  const [first, second] = all('.aw-rule')
  expect(first!.textContent).toContain('Preparation unconfirmed')
  expect(first!.textContent).not.toContain('Last ·')
  expect(second!.textContent).toContain('Check schedule time')
  await click(first!)
  expect(find('.aw-detail').textContent).toContain('Preparation unconfirmed')
  expect(find('.aw-detail').textContent).toContain('No record')
})
