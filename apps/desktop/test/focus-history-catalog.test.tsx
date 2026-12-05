// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionHistoryDescriptor } from '@agentmux/core'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { useFocusHistorySources, type FocusHistoryCatalogue } from '../src/renderer/src/lib/focus-history-sources'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'

const dom = composerDOM()
const sources = (count: number): AgentSessionHistoryDescriptor[] => Array.from({ length: count }, (_, index) => ({
  hostId: 'original-host', agentSessionId: `retained-original-${index}`, state: 'retired'
}))
let observed: FocusHistoryCatalogue
function Catalogue({ enabled = true, complete = false }: { enabled?: boolean; complete?: boolean }) {
  observed = useFocusHistorySources(enabled, undefined, complete)
  return <output data-count={observed.sources.length} data-available={observed.available}>{observed.error}</output>
}
beforeEach(() => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  useAppStore.setState({ config: composerConfig, sessions: [], timelines: {}, tabs: {}, layouts: {},
    mainSurface: 'agents', agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } },
    scratchTopicSnapshots: {}, spatialRequests: {}, spaceZoneBindings: {}, topicCategories: [] })
})

it.each([513, 1025])('retains every valid source from an original catalogue of %i', async count => {
  const original = sources(count), read = vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: original, warnings: [] })
  await dom.render(<Catalogue />)
  expect(observed.error).toBeNull()
  expect(observed.available).toBe(true)
  expect(observed.sources).toBe(original)
  expect(observed.sources.at(-1)?.agentSessionId).toBe(`retained-original-${count - 1}`)
  expect(read).toHaveBeenCalledOnce()
})

it('keeps the complete known catalogue after a failed refresh and retries the original owner', async () => {
  const original = sources(513), refreshed = sources(1025)
  const read = vi.spyOn(api.sessions, 'historySources').mockResolvedValueOnce({ sources: original, warnings: [] })
    .mockRejectedValueOnce(new Error('Original source observation unavailable')).mockResolvedValueOnce({ sources: refreshed, warnings: [] })
  await dom.render(<Catalogue />)
  await act(async () => observed.refresh())
  expect(observed.sources).toBe(original)
  expect(observed.error).toContain('Original source observation unavailable')
  expect(observed.available).toBe(false)
  await act(async () => observed.refresh())
  expect(observed.sources).toBe(refreshed)
  expect(observed.error).toBeNull()
  expect(observed.available).toBe(true)
  expect(read).toHaveBeenCalledTimes(3)
})

it('does not start catalogue observation for an inactive consumer or apply its late result', async () => {
  let resolve!: (value: AgentSessionHistoryDescriptor[]) => void
  const read = vi.spyOn(api.sessions, 'historySources').mockImplementation(() => new Promise(done => { resolve = sources => done({ sources, warnings: [] }) }))
  await dom.render(<Catalogue enabled={false} />)
  expect(read).not.toHaveBeenCalled()
  await dom.render(<Catalogue />)
  expect(read).toHaveBeenCalledOnce()
  await dom.render(<Catalogue enabled={false} />)
  await act(async () => resolve(sources(513)))
  expect(observed.sources).toHaveLength(0)
  expect(observed.error).toBeNull()
})

it('finds a retained conversation beyond the old threshold in the real Focus consumer without reading bodies or controlling Runs', async () => {
  const all = sources(513)
  const read = vi.spyOn(api.sessions, 'historySources')
    .mockResolvedValueOnce({ sources: all.slice(0, 1), warnings: [], next: [{ hostId: 'original-host', agentSessionId: 'retained-original-0' }] })
    .mockResolvedValueOnce({ sources: all.slice(1), warnings: [] })
  const history = vi.spyOn(api.sessions, 'historyPage'), search = vi.spyOn(api.search, 'query')
  const controls = (['launchAgent', 'recover', 'resume', 'stop', 'write', 'interrupt'] as const)
    .map(name => vi.spyOn(api.sessions, name))
  await dom.render(<GlobalFocusSurface workspaceOpen={false} />)
  const input = dom.container.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')
  expect(input).not.toBeNull()
  expect(read).toHaveBeenCalledExactlyOnceWith({ observation: true, page: true })
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'retained-original-512')
    input!.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(read).toHaveBeenLastCalledWith({ observation: true, page: true, hostId: 'original-host', afterAgentSessionId: 'retained-original-0' })
  const result = dom.container.querySelector('[aria-label="Matching retained conversations"]')
  expect(result).not.toBeNull()
  expect(result!.querySelectorAll('strong')).toHaveLength(1)
  expect(result!.textContent).toContain('retained-original-512')
  expect(result!.querySelector('button')?.textContent).toBe('Read conversation')
  expect(dom.container.textContent).not.toContain('Core catalogue limit')
  expect(history).not.toHaveBeenCalled(); expect(search).not.toHaveBeenCalled()
  for (const control of controls) expect(control).not.toHaveBeenCalled()
})

it('keeps the initial page bounded and retries a failed continuation without rereading other Hosts', async () => {
  const [first, second, final] = sources(3)
  const next = [{ hostId: first!.hostId, agentSessionId: first!.agentSessionId }]
  const unrelated = { ...first!, hostId: 'another' }
  const read = vi.spyOn(api.sessions, 'historySources')
    .mockResolvedValueOnce({ sources: [first!, unrelated], warnings: [], next })
    .mockRejectedValueOnce(Error('Owner temporarily unavailable'))
    .mockResolvedValueOnce({ sources: [second!], warnings: [], next: [{ ...next[0]!, agentSessionId: second!.agentSessionId }] })
    .mockResolvedValueOnce({ sources: [final!], warnings: [] })
  await dom.render(<Catalogue />)
  expect(read).toHaveBeenCalledExactlyOnceWith({ observation: true, page: true })
  expect(observed.available).toBe(false)
  expect(observed.loading).toBe(false)
  await act(async () => observed.loadMore!())
  const continuation = { observation: true, page: true, hostId: first!.hostId, afterAgentSessionId: first!.agentSessionId }
  expect(read).toHaveBeenLastCalledWith(continuation)
  expect(observed.error).toContain('Owner temporarily unavailable')
  expect(observed.sources).toEqual([first, unrelated])
  await act(async () => observed.refresh())
  expect(read).toHaveBeenLastCalledWith(continuation)
  expect(observed.error).toBeNull()
  expect(observed.sources).toEqual([first, unrelated, second])
  await dom.render(<Catalogue complete />)
  expect(read).toHaveBeenCalledTimes(4)
  expect(read).toHaveBeenLastCalledWith({ ...continuation, afterAgentSessionId: second!.agentSessionId })
  expect(observed.sources).toEqual([first, unrelated, second, final])
  expect(observed.loadMore).toBeUndefined()
  expect(observed.available).toBe(true)
})

it('resolves a saved action beyond the first page by exact identity without draining the archive', async () => {
  const [first] = sources(1)
  const source = { hostId: 'original-host', agentSessionId: 'retired-task', state: 'retired' as const, retiredAt: 2 }
  const read = vi.spyOn(api.sessions, 'historySources').mockResolvedValueOnce({ sources: [first!], warnings: [],
    next: [{ hostId: first!.hostId, agentSessionId: first!.agentSessionId }] })
  const lookup = vi.spyOn(api.sessions, 'historySource').mockImplementation(async reference => ({ reference, source, issue: null }))
  const entry = { sessionId: source.agentSessionId, focusedAt: 1, identity: { name: 'Original task', kind: 'agent' as const,
    hostId: source.hostId, providerId: 'generic', workspacePath: 'project', project: { id: 'project', name: 'Saved project' } } }
  useAppStore.setState({ agentFocus: { execution: { sessionId: null, history: [entry] }, pmo: { sessionId: null } } })
  await dom.render(<GlobalFocusSurface workspaceOpen={false} />)
  const toggle = dom.container.querySelector<HTMLButtonElement>('[aria-label="Retained projects"]')
  if (toggle?.getAttribute('aria-expanded') === 'false') await act(async () => toggle.click())
  const trigger = dom.container.querySelector<HTMLButtonElement>('[data-saved-focus-session="retired-task"] button')
  expect(trigger).not.toBeNull()
  await act(async () => { trigger!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2, cancelable: true })) })
  expect(lookup).toHaveBeenCalledExactlyOnceWith({ hostId: source.hostId, agentSessionId: source.agentSessionId })
  expect(read).toHaveBeenCalledOnce()
  await vi.waitFor(() => expect([...document.querySelectorAll('[role="menuitem"]')].some(row => row.textContent === 'Resume from here')).toBe(true))
})
