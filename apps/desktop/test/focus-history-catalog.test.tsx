// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionHistoryDescriptor } from '@agentmux/core'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { useFocusHistorySources, type FocusHistoryCatalogue } from '../src/renderer/src/lib/focus-history-sources'
import type { RuntimeEvent } from '../src/shared/contracts'
import { projectDesktopRuntimeEvent } from '../src/main/session-continuity-display'
import { agentCreationFixture } from './helpers/agent-creation-fixture'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'

const dom = composerDOM()
const sources = (count: number): AgentSessionHistoryDescriptor[] => Array.from({ length: count }, (_, index) => ({
  hostId: 'original-host', agentSessionId: `retained-original-${index}`, state: 'retired'
}))
let observed: FocusHistoryCatalogue
function Catalogue({ enabled = true, complete = false, check = false, hosts }: { enabled?: boolean; complete?: boolean; check?: boolean; hosts?: string[] }) {
  observed = useFocusHistorySources(enabled, hosts, complete, check)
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

it('observes original locations only on request across pages and drops old checks when a Host fails', async () => {
  const [first, other] = sources(2)
  const next = [{ hostId: first!.hostId, agentSessionId: first!.agentSessionId }]
  const missing = { ...other!, originalSession: 'not-found' as const }
  const read = vi.spyOn(api.sessions, 'historySources')
    .mockResolvedValueOnce({ sources: [first!, other!], warnings: [] })
    .mockResolvedValueOnce({ sources: [first!], warnings: [], next })
    .mockResolvedValueOnce({ sources: [missing], warnings: [] })
    .mockRejectedValueOnce(Error('Host offline'))
    .mockResolvedValueOnce({ sources: [first!, { ...other!, originalSession: 'path-present' }], warnings: [] })
  await dom.render(<Catalogue complete />)
  expect(read).toHaveBeenCalledExactlyOnceWith({ observation: true, page: true })
  await dom.render(<Catalogue complete check />)
  const request = { observation: true, page: true, checkOriginalSession: true }
  expect(read).toHaveBeenNthCalledWith(2, request)
  expect(read).toHaveBeenNthCalledWith(3, { ...request, hostId: first!.hostId, afterAgentSessionId: first!.agentSessionId })
  expect(observed.sources).toEqual([first, missing])
  await act(async () => observed.refresh())
  expect(observed.error).toContain('Host offline')
  expect(observed.sources).toEqual([first, other])
  await act(async () => observed.refresh())
  expect(observed.sources[1]?.originalSession).toBe('path-present')
  expect(observed.available).toBe(true)
})

it('ignores location claims from a late page after leaving checked history', async () => {
  const [original] = sources(1)
  let release!: () => void
  const page = new Promise<void>(resolve => { release = resolve })
  const read = vi.spyOn(api.sessions, 'historySources')
    .mockImplementationOnce(async () => {
      await page
      return { sources: [{ ...original!, originalSession: 'not-found' }], warnings: [] }
    }).mockResolvedValueOnce({ sources: [original!], warnings: [] })
  await dom.render(<Catalogue check />)
  await dom.render(<Catalogue />)
  await act(async () => release())
  expect(observed.sources).toEqual([original])
  expect(read).toHaveBeenCalledTimes(2)
  expect(read).toHaveBeenLastCalledWith({ observation: true, page: true })
})

it('rejects a superseded absence when a checked refresh fails', async () => {
  const original = sources(1)[0]!
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const read = vi.spyOn(api.sessions, 'historySources')
    .mockResolvedValueOnce({ sources: [original], warnings: [] })
    .mockImplementationOnce(async () => {
      await pending
      return { sources: [{ ...original, originalSession: 'not-found' }], warnings: [] }
    }).mockRejectedValueOnce(Error('offline'))
  await dom.render(<Catalogue check />)
  await act(async () => observed.refresh())
  await act(async () => observed.refresh())
  expect(read).toHaveBeenCalledTimes(2)
  await act(async () => release())
  expect(read).toHaveBeenCalledTimes(3)
  expect(observed.error).toContain('offline')
  expect(observed.sources).toEqual([original])
})

it('rechecks changed bindings once, fences a late answer and refreshes beyond one failed lookup', async () => {
  let emit!: (event: RuntimeEvent) => void
  vi.spyOn(api.sessions, 'onEvent').mockImplementation(listener => { emit = listener; return () => {} })
  const hostId = 'local', agentSessionId = 'saved-session'
  const provider = agentCreationFixture(composerSession(agentSessionId))
  const session = (id: string) => ({ ...provider, hostId, agentSessionId,
    nativeHandle: { kind: 'provider' as const, providerId: provider.providerId, sessionId: id, transcriptPath: id } })
  const tick = (id: string) => emit({ type: 'core', hostId, event: projectDesktopRuntimeEvent({ type: 'agent-session', session: session(id) }) })
  const a = { hostId, agentSessionId, state: 'active' as const, history: session('a'), originalSession: 'not-found' as const }
  const other = { ...a, agentSessionId: 'other' }
  const read = vi.spyOn(api.sessions, 'historySources')
    .mockResolvedValueOnce({ sources: [a, other], warnings: [] })
    .mockResolvedValueOnce({ sources: [{ ...other, originalSession: 'path-present' }], warnings: [] })
    .mockResolvedValueOnce({ sources: [], warnings: [] })
  let release!: () => void
  const blocked = new Promise<void>(resolve => { release = resolve })
  const exact = vi.spyOn(api.sessions, 'historySource').mockImplementationOnce(async reference => {
    await blocked
    return { reference, source: { ...a, history: session('b') }, issue: null }
  }).mockRejectedValueOnce(Error('unavailable')).mockImplementationOnce(async reference =>
    ({ reference, source: { ...a, history: session('c') }, issue: null }))
  await dom.render(<Catalogue check hosts={[hostId]} />)
  await act(async () => { tick('a'); tick('a') })
  expect(exact).not.toHaveBeenCalled()
  await act(async () => { tick('b'); tick('b'); tick('c') })
  expect(observed.sources[0]?.originalSession).toBeUndefined()
  expect(exact).toHaveBeenCalledExactlyOnceWith({ hostId, agentSessionId, checkOriginalSession: true })
  await act(async () => release())
  expect(exact).toHaveBeenCalledTimes(2)
  expect(observed.sources[0]?.originalSession).toBeUndefined()
  await act(async () => observed.refresh())
  expect(read).toHaveBeenCalledTimes(2)
  expect(observed.sources.map(source => source.originalSession)).toEqual(['not-found', 'path-present'])
  exact.mockImplementationOnce(async reference => ({ reference, source: a, issue: null }))
  await act(async () => { tick('d'); tick('d') })
  expect(exact).toHaveBeenCalledTimes(4)
  expect(observed.sources[0]?.originalSession).toBe('unconfirmed')
  await dom.render(<Catalogue check hosts={['replacement']} />)
  expect(observed.sources.every(source => !source.originalSession)).toBe(true)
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
