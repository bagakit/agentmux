// @vitest-environment happy-dom
import { fixtureEpoch, fixtureClock } from '../../../test/fixture-values.mjs'
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { AutomationParamsMap, Row } from '@agentmux/automation'
import { callAutomationWorkspace } from '../src/main/automation-workspace-ipc'
import { AutomationOverview } from '../src/renderer/src/components/automation/AutomationOverview'
import { api } from '../src/renderer/src/lib/api'
import { desktopUserFragments } from '../src/renderer/src/lib/desktop-user-state'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'

type Method = 'automation.naming.preview' | 'automation.naming.apply' | 'automation.naming.undo'
type Item = AutomationParamsMap[Method]['items'][number]
const dom = composerDOM()
const now = fixtureEpoch(20815, 25200)
const row = (id: string, title = 'Daily', actions = ['inspect', 'naming']): Row => ({
  ref: { kind: 'schedule', hostId: 'local', scheduleId: id },
  target: { kind: 'agent', id: 'writer', label: 'Writer' }, origin: 'manual', title,
  ruleLabel: 'Daily', basis: 'v1', actions, state: 'active', nextEligibleAt: now + 1000,
})
const peer = { id: 'peer', kind: 'ssh' as const, label: 'This Mac', hostname: 'studio' }
function connect(runtimeId: string) {
  useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts, peer] },
    hostTransports: { peer: { state: 'connected', runtimeId, transport: 'ssh',
      fallback: false, observedAt: 2, establishedAt: 1 } } })
}
beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(now)
  vi.spyOn(desktopUserFragments, 'load').mockResolvedValue(null)
})

const panel = () => document.querySelector<HTMLElement>('.aw-sheet')!
const field = (index = 0) => panel().querySelectorAll<HTMLInputElement>('input[type=text]')[index]!
const button = (selector: string) => panel().querySelector<HTMLButtonElement>(selector)!
async function click(selector: string) { await act(async () => button(selector).click()) }
async function edit(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const start = () => dom.click('.aw-name-trigger')
const save = async () => { await click('.aw-name-review'); await click('.aw-name-confirm') }
const suggest = (target: Item) => ({ ...target, status: 'ready', reason: 'target-time', suggestedTitle: `Writer · ${fixtureClock(10, 0)}` })

async function open(read: (host: string, cursor?: string) => Row[], reply: (host: string, item: Item) => unknown) {
  const calls: { host: string; method: Method; items: Item[] }[] = []
  const hostCall = async (host: string, method: Method | 'automation.list', input: { items: Item[]; cursor?: string }) => {
    if (method === 'automation.list') {
      const all = read(host, input.cursor)
      return { rows: all.slice(0, 100), asOf: now, coverage: [{ source: 'schedules', state: 'complete' }],
        ...(all.length > 100 && { nextCursor: 'next' }) }
    }
    calls.push({ host, method, items: input.items })
    return { items: input.items.map(item => reply(host, item)) }
  }
  vi.spyOn(api.automation, 'workspace').mockImplementation(((host, method, input, route) =>
    callAutomationWorkspace(hostCall as Parameters<typeof callAutomationWorkspace>[0], host, method, input, route,
      () => ({ runtimeId: useAppStore.getState().hostTransports?.peer?.runtimeId!, ownerInstanceId: 'instance' }))) as typeof api.automation.workspace)
  await dom.render(<AutomationOverview onClose={vi.fn()} onBack={undefined} onOpenHooks={vi.fn()} />)
  return calls
}

it('previews filtered loaded rules only, protects originals and restores the current default after a separate confirmation', async () => {
  let active = row('first'), applied = ''
  const legacy = row('legacy', 'Daily review', ['inspect', 'rename'])
  const calls = await open(() => [active, { ...row('outside', 'Weekly'), ruleLabel: 'Monday' }, row('manual', 'Daily hand written'), legacy],
    (_, item) => {
      if ('title' in item) {
        const { title, ...identity } = item
        active = { ...active, title }
        applied = item.operationId
        return { ...identity, status: 'confirmed' }
      }
      if ('appliedOperationId' in item) {
        const { appliedOperationId, defaultTitle, ...identity } = item
        active = { ...active, title: defaultTitle }
        return { ...identity, status: 'confirmed' }
      }
      if (item.expectedTitle === 'Daily hand written') return { ...item, status: 'protected' }
      return applied ? { ...item, status: 'undoable', appliedOperationId: applied, defaultTitle: `Updated writer · ${fixtureClock(10, 0)}` } : suggest(item)
    })
  await dom.click('.aw-filter-button')
  await edit(dom.container.querySelector('input[type=search]')!, 'Daily')
  await start()
  expect(calls[0]?.items.map(item => item.expectedTitle)).toEqual(['Daily', 'Daily hand written'])
  expect(panel().textContent).toContain('Existing title protected')
  expect(panel().textContent).toContain('Host support or permission missing')
  expect(field().value).toBe(`Writer · ${fixtureClock(10, 0)}`)
  expect(button('.aw-name-review').disabled).toBe(true)
  await edit(field(), '🙂'.repeat(81))
  expect(button('.aw-name-review').disabled).toBe(true)
  await edit(field(), 'Daily')
  expect(button('.aw-name-review').disabled).toBe(true)
  await edit(field(), '  Check release notes  ')
  await click('.aw-name-review')
  expect(calls).toHaveLength(1)
  expect(panel().textContent).toContain('Check release notes')
  await click('.aw-name-back')
  expect(field().value).toBe('  Check release notes  ')
  await save()
  expect(calls[1]?.items).toEqual([{ ref: active.ref, expectedTitle: 'Daily', basis: 'v1', operationId: expect.any(String), title: 'Check release notes' }])
  expect(panel().textContent).toContain('Saved')
  await click('.aw-name-undo')
  expect(panel().textContent).toContain(`Updated writer · ${fixtureClock(10, 0)}`)
  await click('.aw-name-select')
  await click('.aw-name-review')
  expect(calls).toHaveLength(3)
  await click('.aw-name-confirm')
  expect(calls[3]?.items).toEqual([{ ref: active.ref, expectedTitle: 'Check release notes', basis: 'v1', operationId: expect.any(String),
    appliedOperationId: applied, defaultTitle: `Updated writer · ${fixtureClock(10, 0)}` }])
  expect(active.title).toBe(`Updated writer · ${fixtureClock(10, 0)}`)
  expect(panel().textContent).toContain('Restored')
})

it('keeps same-ref owners separate and retries only the original unknown item after closing the sheet', async () => {
  connect('rt-peer')
  let lost = true
  const calls = await open(() => [row('shared')], (host, item) => {
    if (!('title' in item)) return suggest(item)
    const { title, ...identity } = item
    if (host === 'peer' && lost) { lost = false; throw new Error('Lost acknowledgement') }
    return { ...identity, status: 'confirmed' }
  })
  await start()
  await click('.aw-name-select')
  await save()
  const writes = () => calls.filter(c => c.method === 'automation.naming.apply')
  expect(writes().map(c => c.host).sort()).toEqual(['local', 'peer'])
  expect(writes().every(c => c.items[0]?.ref.hostId === 'local')).toBe(true)
  expect(panel().textContent).toContain('Confirmed 1 / 2')
  await click('.aw-sheet-heading button')
  await start()
  await click('.aw-name-retry')
  expect(writes()).toHaveLength(3)
  expect(writes()[2]).toEqual(writes().find(c => c.host === 'peer'))
  expect(panel().textContent).toContain('Confirmed 2 / 2')
})

it('does not send the previewed name to a replacement owner', async () => {
  connect('rt-peer')
  const calls = await open(host => host === 'peer' ? [row('shared')] : [], (_, item) => suggest(item))
  await start()
  await click('.aw-name-select')
  await click('.aw-name-review')
  await act(async () => connect('rt-replacement'))
  await click('.aw-name-confirm')
  expect(calls.map(c => c.method)).toEqual(['automation.naming.preview'])
  expect(vi.mocked(api.automation.workspace).mock.calls.some(([, method]) => method === 'automation.naming.apply')).toBe(false)
  expect(panel().textContent).toContain('Original Host or permission unavailable')
})

it('does not read beyond loaded pages and keeps each preview within its page limit', async () => {
  const many = Array.from({ length: 101 }, (_, i) => row('rule-' + i))
  const calls = await open((_, cursor) => cursor ? many.slice(100) : many, (_, item) => suggest(item))
  await start()
  expect(calls[0]?.items).toHaveLength(100)
  expect(panel().textContent).toContain('Loaded matches only')
  await click('.aw-sheet-heading button')
  await dom.click('.aw-tabs [data-view=all]')
  const more = [...dom.container.querySelectorAll('button')].find(b => b.textContent?.includes('Load more'))!
  await act(async () => more.click())
  await start()
  expect(calls[1]?.items).toHaveLength(100)
  await edit(field(), 'Updated page one')
  await click('.aw-naming-pages button:last-child')
  expect(button('.aw-name-review').disabled).toBe(true)
  await click('.aw-naming-pages button:first-child')
  expect(field().value).toBe('Updated page one')
  expect(button('.aw-name-review').disabled).toBe(false)
  expect(calls[2]?.items).toEqual([{ ref: many[100]!.ref, expectedTitle: 'Daily', basis: 'v1' }])
  expect(calls.every(c => c.method === 'automation.naming.preview')).toBe(true)
})

it('requires a public purpose for an empty suggestion and keeps conflicts out of the retry set', async () => {
  const calls = await open(() => [row('manual')], (_, item) => {
    if (!('title' in item)) return { ...item, status: 'ready', reason: 'needs-purpose' }
    const { title, ...identity } = item
    return { ...identity, status: 'conflict' }
  })
  await start()
  expect(field().value).toBe('')
  await click('.aw-naming-item input[type=checkbox]')
  expect(button('.aw-name-review').disabled).toBe(true)
  await edit(field(), '核对发布风险')
  await save()
  expect(calls[1]?.items[0]).toMatchObject({ title: '核对发布风险' })
  expect(panel().textContent).toContain('核对发布风险')
  expect(panel().textContent).toContain('Rule changed')
  expect(button('.aw-name-retry')).toBeNull()
})

it('never offers to undo another operation that later saved the same text', async () => {
  let saved = false
  const calls = await open(() => [row('original', saved ? `Writer · ${fixtureClock(10, 0)}` : 'Daily')], (_, item) => {
    if ('title' in item) {
      const { title, ...identity } = item
      saved = true
      return { ...identity, status: 'confirmed' }
    }
    return saved ? { ...item, status: 'undoable', appliedOperationId: 'another-save', defaultTitle: 'Daily' } : suggest(item)
  })
  await start()
  await click('.aw-name-select')
  await save()
  await click('.aw-name-undo')
  expect(panel().textContent).toContain('Rule changed')
  expect(panel().querySelector('input[type=checkbox]')).toBeNull()
  expect(button('.aw-name-review').disabled).toBe(true)
  expect(calls.map(c => c.method)).toEqual(['automation.naming.preview', 'automation.naming.apply', 'automation.naming.preview'])
})

it('can explicitly dismiss an uncertain batch without sending again or blocking a new preview', async () => {
  const calls = await open(() => [row('initial')], (_, item) => {
    if (!('title' in item)) return suggest(item)
    const { title, ...identity } = item
    return { ...identity, status: 'unknown' }
  })
  await start()
  await click('.aw-name-select')
  await save()
  expect(panel().textContent).toContain('Verify on the original Host')
  await click('.aw-name-dismiss')
  await start()
  expect(field().value).toBe(`Writer · ${fixtureClock(10, 0)}`)
  expect(calls.map(c => c.method)).toEqual(['automation.naming.preview', 'automation.naming.apply', 'automation.naming.preview'])
})
