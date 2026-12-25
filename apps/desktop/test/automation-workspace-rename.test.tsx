// @vitest-environment happy-dom
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { AutomationParamsMap, Query, Row } from '@agentmux/automation'
import { callAutomationWorkspace } from '../src/main/automation-workspace-ipc'
import { AutomationOverview } from '../src/renderer/src/components/automation/AutomationOverview'
import { api } from '../src/renderer/src/lib/api'
import { desktopUserFragments } from '../src/renderer/src/lib/desktop-user-state'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { deferred } from './helpers/deferred'

const dom = composerDOM()
const now = fixtureEpoch(20815, 25200)
type Request = AutomationParamsMap['automation.rename']
const start = '.aw-rename-trigger'
const field = '.aw-rename input'
const save = '.aw-rename-save'
const detail = '.aw-detail'
const text = (selector: string) => dom.container.querySelector(selector)?.textContent
const input = () => dom.container.querySelector<HTMLInputElement>(field)!
const key = (value: string, options?: KeyboardEventInit) => dom.press(value, options, input())
const target = (title: string) => '.aw-rule[title^="' + title + '"]'

function schedule(id = 'one', title = 'Report'): Row {
  const at = now + 3_600_000
  return { ref: { kind: 'schedule', hostId: 'local', scheduleId: id }, title,
    target: { kind: 'agent', id: 'writer', label: 'Writer' },
    origin: 'manual', state: 'active', nextEligibleAt: at, ruleLabel: 'Daily', basis: 'v1', actions: ['inspect', 'rename'],
    forecastBlocked: false, occurrences: [
      { kind: 'next-due', scheduleId: id, revision: 1, at },
      { kind: 'projected', scheduleId: id, revision: 1, at: at + 86_400_000 }
    ] }
}

function configure(owner?: string, connected = true) {
  const host = { id: 'peer', kind: 'ssh' as const, label: 'This Mac', hostname: 'studio' }
  useAppStore.setState({ config: { ...composerConfig, automation: { calendarTimezone: 'UTC' },
    hosts: owner ? [...composerConfig.hosts, host] : composerConfig.hosts },
    hostTransports: owner && connected ? { peer: { state: 'connected', runtimeId: owner, transport: 'ssh',
      fallback: false, observedAt: 2, establishedAt: 1 } } : {} })
}

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(now)
  vi.spyOn(desktopUserFragments, 'load').mockResolvedValue(null)
  configure()
})

async function type(value: string, el = input()) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

type Read = Row[] | { rows: Row[]; nextCursor?: string }

async function open(rows: (host: string, query: Query) => Read | Promise<Read>, write: (request: Request) => unknown,
  owner = () => useAppStore.getState().hostTransports?.peer?.runtimeId) {
  // Keep Main's real parameter, owner-fence and receipt checks. Only the execution Host is a fixture.
  const call = async (host: string, method: string, input: Request | Query) => {
    if (method === 'automation.list' && 'scope' in input) {
      const page = await rows(host, input)
      return { ...(Array.isArray(page) ? { rows: page } : page), asOf: now, coverage: [{ source: 'schedules', state: 'complete' }] }
    }
    if (method !== 'automation.rename' || !('expectedTitle' in input)) throw Error('Unexpected operation')
    return write(input)
  }
  const rpc = vi.spyOn(api.automation, 'workspace').mockImplementation(((host, method, input, route) =>
    callAutomationWorkspace(call as Parameters<typeof callAutomationWorkspace>[0], host, method, input, route,
      () => ({ runtimeId: owner()!, ownerInstanceId: 'instance' }))) as typeof api.automation.workspace)
  await dom.render(<AutomationOverview onClose={vi.fn()} onBack={undefined} onOpenHooks={vi.fn()} />)
  return rpc
}

function receipt({ ref, title, basis, operationId }: Request) {
  return { ref, title, basis, operationId }
}

it('renames every date in place, keeping the selected occurrence, keyboard and other same-title rules', async () => {
  let row = schedule()
  const other = { ...schedule('other'), actions: ['inspect'] }
  const rpc = await open(() => [row, other], request => {
    row = { ...row, title: request.title }
    return receipt(request)
  })
  expect(text('.team-calendar')).toContain('Agenda')
  await dom.click('[data-surface-mode="agenda"]')
  await dom.click('.team-calendar__event')
  await dom.click(start)
  expect(document.activeElement).toBe(input())
  expect(input().value).toBe('Report')
  expect(text(detail)).toContain('all dates')
  await type('  ')
  await key('Enter')
  await type('🗓'.repeat(81))
  await key('Enter')
  expect(dom.container.querySelector<HTMLButtonElement>(save)?.disabled).toBe(true)
  const title = '🗓'.repeat(80)
  await type('  ' + title + '  ')
  await key('Enter', { isComposing: true })
  await key('Escape', { keyCode: 229 })
  expect(input().value).toContain(title)
  expect(rpc).toHaveBeenCalledOnce()
  await key('Enter')
  const writes = rpc.mock.calls.filter(([, method]) => method === 'automation.rename')
  expect(writes).toHaveLength(1)
  expect(writes[0]?.[2]).toEqual({ ref: row.ref, basis: 'v1', expectedTitle: 'Report', title, operationId: expect.any(String) })
  expect(text('.aw-detail h2')).toBe(title)
  expect(text('.team-calendar__selected')).toContain('Next due')
  expect(document.activeElement).toBe(dom.container.querySelector(start))
  const agenda = () => Array.from(dom.container.querySelectorAll('.team-calendar__event'), el => el.textContent!)
  expect(agenda().filter(value => value.includes(title))).toHaveLength(2)
  expect(agenda().filter(value => value.includes('Report'))).toHaveLength(2)
  expect(dom.container.querySelector('.team-calendar__event[aria-pressed=true]')?.textContent).toContain(title)
  await dom.click(start)
  await type('Cancel')
  await key('Escape')
  expect(input()).toBeNull()
  expect(text(detail)).toContain(title)
  expect(document.activeElement).toBe(dom.container.querySelector(start))
  await dom.click('.aw-detail-back button')
  await dom.click('.aw-tabs [data-view=all]')
  await dom.click(target('Report'))
  expect(text(detail)).toContain('Report')
  expect(dom.container.querySelector(start)).toBeNull()
  expect(dom.draft()).toBe('Keep my draft')
})

async function edit(title: string) {
  await dom.click('.aw-tabs [data-view=all]')
  await dom.click(target(title))
  await dom.click(start)
}

it.each(['SCHEDULE_REVISION_CONFLICT', 'CONTROL_REQUEST_CONFLICT'])(
  'preserves a draft through %s, requiring a reviewed current rule for a new operation', async code => {
    let row = schedule()
    const write = vi.fn((request: Request) => {
      if (row.title === 'Report') {
        row = { ...row, title: 'Peer edit', basis: 'v2' }
        throw Object.assign(new Error('Changed at source'), { code })
      }
      row = { ...row, title: request.title }
      return receipt(request)
    })
    await open(() => [row], write)
    await edit('Report')
    await type('My draft')
    await dom.click(save)
    expect(text('.aw-detail h2')).toBe('Peer edit')
    expect(input().value).toBe('My draft')
    await key('Enter')
    expect(write).toHaveBeenCalledOnce()
    expect(text('.aw-rename-review')).toBe('Keep my draft')
    await dom.click('.aw-rename-review')
    expect(input().value).toBe('My draft')
    await key('Enter')
    expect(write).toHaveBeenCalledTimes(2)
    const [first, second] = write.mock.calls.map(([call]) => call)
    expect(second).toEqual({ ...first, basis: 'v2', expectedTitle: 'Peer edit', operationId: expect.any(String) })
    expect(second?.operationId).not.toBe(first?.operationId)
    expect(text('.aw-detail h2')).toBe('My draft')
  })

it('rechecks a lost receipt by the same operation after leaving and reopening the detail', async () => {
  let row = schedule()
  const lost = deferred<never>()
  const write = vi.fn((request: Request) => {
    if (row.title === 'Report') {
      row = { ...row, title: request.title }
      return lost.promise
    }
    return receipt(request)
  })
  await open(() => [row], write)
  await edit('Report')
  await type('New name')
  await key('Enter')
  await key('Enter')
  await dom.click('.aw-detail-back button')
  await act(async () => lost.reject(Error('Reply not received')))
  expect(write).toHaveBeenCalledOnce()
  await dom.click(target('New name'))
  expect(text('.aw-rename')).toContain('unconfirmed')
  expect(input().readOnly).toBe(true)
  await dom.click(save)
  expect(write).toHaveBeenCalledTimes(2)
  expect(write.mock.calls[1]).toEqual(write.mock.calls[0])
  expect(text('.aw-detail h2')).toBe('New name')
  expect(input()).toBeNull()
})

it('publishes only an exact receipt on the selected remote page even if its reload fails', async () => {
  configure('original')
  const writes = vi.fn(receipt)
  const rpc = await open(host => {
    if (host === 'peer' && writes.mock.calls.length) throw Error('Read unavailable')
    return [schedule('one', host === 'peer' ? 'Remote' : 'Local')]
  }, writes)
  await edit('Remote')
  await type('Local')
  await dom.click(save)
  expect(writes).toHaveBeenCalledOnce()
  expect(rpc).toHaveBeenCalledWith('peer', 'automation.rename',
    { ref: schedule().ref, basis: 'v1', expectedTitle: 'Remote', title: 'Local', operationId: expect.any(String) },
    expect.objectContaining({ host: expect.objectContaining({ id: 'peer', hostname: 'studio' }), runtimeId: 'original' }))
  expect(rpc.mock.calls.filter(([host]) => host === 'local')).toHaveLength(1)
  expect(text('.aw-detail h2')).toBe('Local')
  expect(dom.container.querySelectorAll(target('Local'))).toHaveLength(2)
  await dom.click('.aw-detail-back button')
  await dom.click('.aw-tabs [data-view=calendar]')
  await dom.click('[data-surface-mode="agenda"]')
  expect(dom.container.querySelectorAll('.team-calendar__event[title*="Local"]')).toHaveLength(4)
})

it('never moves a pending rename into a disconnected alias reused by another Runtime', async () => {
  configure('original')
  const delayed = deferred<ReturnType<typeof receipt>>()
  const write = vi.fn((_request: Request) => delayed.promise)
  const rpc = await open(host => host === 'peer' ? [schedule()] : [], write)
  await edit('Report')
  await type('Private draft')
  await dom.click(save)
  await act(async () => configure('original', false))
  expect(text(detail)).toBeUndefined()
  await act(async () => configure('replacement'))
  await dom.click(target('Report'))
  await act(async () => delayed.resolve(receipt(write.mock.calls[0]![0])))
  expect(text('.aw-detail h2')).toBe('Report')
  expect(text('.aw-board')).not.toContain('Private draft')
  await dom.click(start)
  expect(input().value).toBe('Report')
  expect(write).toHaveBeenCalledOnce()
  expect(rpc.mock.calls.filter(([host, method]) => host === 'peer' && method === 'automation.list')).toHaveLength(2)
})

it('preserves the search and current rule when a confirmed new title no longer matches', async () => {
  let row = schedule()
  await open(() => [row], request => {
    row = { ...row, title: request.title }
    return receipt(request)
  })
  await dom.click('.aw-tabs [data-view=all]')
  await dom.click('.aw-filter-button')
  const search = dom.container.querySelector<HTMLInputElement>('.aw-filters input[type=search]')!
  await type('Report', search)
  await dom.click('.aw-rule')
  await dom.click(start)
  await type('Digest')
  await dom.click(save)
  expect(text('.aw-detail h2')).toBe('Digest')
  expect(search.value).toBe('Report')
  expect(dom.container.querySelector('.aw-rule')).toBeNull()
  await dom.click('.aw-detail-back button')
  expect(text(detail)).toBeUndefined()
  expect(search.value).toBe('Report')
})

it('rejects a different Main owner even when the renderer still sees the original connection', async () => {
  configure('original')
  let runtime = 'original'
  const write = vi.fn(receipt)
  await open(host => host === 'peer' ? [schedule()] : [], write, () => runtime)
  await edit('Report')
  await type('Another name')
  runtime = 'different'
  await dom.click(save)
  expect(write).not.toHaveBeenCalled()
  expect(text(detail)).toBeUndefined()
  expect(text('.aw-board')).not.toContain('Another name')
})

it('reopens an uncertain request only on its authenticated owner after a disconnect', async () => {
  configure('original')
  let row = schedule()
  const write = vi.fn((request: Request) => {
    if (row.title === 'Report') {
      row = { ...row, title: request.title }
      return { ...receipt(request), operationId: 'another-request' }
    }
    return receipt(request)
  })
  await open(host => host === 'peer' ? [row] : [], write)
  await edit('Report')
  await type('Roadmap')
  await dom.click(save)
  expect(text('.aw-rename')).toContain('unconfirmed')
  await act(async () => configure('original', false))
  await act(async () => configure('original'))
  expect(text(detail)).toBeUndefined()
  await dom.click(target('Roadmap'))
  expect(text('.aw-rename')).toContain('unconfirmed')
  await dom.click(save)
  expect(write.mock.calls[1]).toEqual(write.mock.calls[0])
  expect(input()).toBeNull()
})

it('keeps the original supervision group and avoids stealing focus after a late reply', async () => {
  const { ref: _ref, forecastBlocked: _blocked, occurrences: _dates, ...fields } = schedule()
  let row: Row = { ...fields, ref: { hostId: 'local', kind: 'progress', agentId: fields.target.id, loopId: 'progress' } }
  const confirmed = deferred<ReturnType<typeof receipt>>()
  const write = vi.fn((_request: Request) => confirmed.promise)
  await open(() => [row], write)
  await dom.click('.aw-tabs [data-view=checks]')
  await dom.click('.aw-rule')
  await dom.click(start)
  await type('Quarterly review')
  await key('Enter')
  const back = dom.container.querySelector<HTMLButtonElement>('.aw-detail-back button')!
  await act(async () => back.focus())
  row = { ...row, title: 'Quarterly review' }
  await act(async () => confirmed.resolve(receipt(write.mock.calls[0]![0])))
  expect(document.activeElement).toBe(back)
  expect(text('.aw-check-group')).toContain('Continuous progress')
  expect(text('.aw-detail h2')).toBe('Quarterly review')
  expect(write.mock.calls[0]![0].ref).toEqual(row.ref)
})

it('supersedes a stale continuation without dropping the requested page or repeating the write', async () => {
  let row = schedule()
  const pending = deferred<Row[]>()
  const cursors: (string | undefined)[] = []
  const write = vi.fn((request: Request) => {
    row = { ...row, title: request.title }
    return receipt(request)
  })
  await open((_host, { cursor }) => {
    cursors.push(cursor)
    if (cursor === 'before') return pending.promise
    if (cursor === 'after') return [schedule('two', 'Second')]
    return { rows: [row], nextCursor: row.title === 'Report' ? 'before' : 'after' }
  }, write)
  await dom.click('[data-surface-mode="agenda"]')
  await dom.click('.team-calendar__event')
  await dom.click('.aw-calendar-more button')
  await dom.click(start)
  await type('Digest')
  await key('Enter')
  expect(cursors).toEqual([undefined, 'before', undefined, 'after'])
  await act(async () => pending.resolve([schedule('two', 'Stale')]))
  expect(text('.aw-detail h2')).toBe('Digest')
  expect(text('.team-calendar__agenda')).toContain('Second')
  expect(text('.team-calendar__agenda')).not.toContain('Stale')
  expect(write).toHaveBeenCalledOnce()
})
