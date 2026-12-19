// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { AgentMuxSearchPage, AgentSessionHistoryDescriptor } from '@agentmux/core'
import { fileUploadRevision } from '@agentmux/core/files'
import { expandComposerInput } from '@agentmux/client-ui/composer-semantic-reference'
import { FocusSearchLocations } from '../src/renderer/src/components/FocusSearchLocations'
import { FocusScanActions } from '../src/renderer/src/components/FocusScanActions'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { LocalRetainedInputDetails } from '../src/renderer/src/components/LocalRetainedInputs'
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore, type AgentSteerQueueEntry } from '../src/renderer/src/store'
import * as workbench from '../src/renderer/src/store'
import { localRetainedInputs } from '../src/renderer/src/lib/local-retained-inputs'
import { inputHistoryMotes } from '../src/renderer/src/input-history/input-history-context'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { createWorkspaceLayout } from '@agentmux/layout'
import { desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { composerDOM, composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { initializeSpatialControlFixture } from './helpers/spatial-control-owner-fixture'
import { moteAgent, moteTopic, scratchWorkspace } from './fixtures/mote-workface'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { SCRATCH_WORKSPACE_ID, scratchTopicDirectoryName } from '@agentmux/host/mote-model'
import * as focusSearch from '../src/renderer/src/lib/focus-search'
import * as searchPresentation from '../src/renderer/src/lib/focus-search-presentation'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'

vi.mock('../src/renderer/src/components/SessionPane', () => ({ SessionPane: () => null }))
const dom = composerDOM()
const result = (values: Partial<ReturnType<typeof focusSearch.searchFocus>> = {}): ReturnType<typeof focusSearch.searchFocus> => ({ contextKeys: new Set(), sessionMatches: {}, projectKeys: new Set(), locations: [], unplaced: [], sources: [], issue: null, ...values })
const source = (hostId: string): AgentSessionHistoryDescriptor => ({ hostId, agentSessionId: 'retained-shared', state: 'retired', history: {
 providerId: 'generic', executorId: 'generic', workspacePath: fixturePath('search/' + hostId), createdAt: 1,
 nativeHandle: { kind: 'provider', providerId: 'generic', sessionId: hostId + '-current' },
 observedNativeHandle: { kind: 'provider', providerId: 'generic', sessionId: hostId + '-observed' },
 previousNativeHandle: { kind: 'provider', providerId: 'generic', sessionId: hostId + '-previous' }
} })
const archivedInput = (operationId: string, text: string): AgentSteerQueueEntry => {
 const key = { kind: 'prompt' as const, agentSessionId: 'original-agent', expectedRun: { runId: 'original-run' }, submissionId: operationId }
 const ref = { key, waitGeneration: 1 }
 return { operationId, text, status: 'deferred', archived: true,
  directInputControl: { kind: 'agent', hostId: 'original-host', agentSessionId: 'original-agent', run: { runId: 'original-run' } },
  directInputBinding: { expectedRun: { runId: 'original-run' }, admissionIntent: { kind: 'manual-actor' } },
  inputReceipt: { key, ref, status: 'terminal-confirmed', persistence: 'confirmed', observation: 'closed', admission: null,
   control: { ref, state: 'dispatch-authorized', gateId: 'original-gate', at: 2 } } }
}
const click = async (button: HTMLElement) => act(async () => button.click())
const query = async (text: string) => act(async () => {
 const input = dom.container.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')!
 expect(input).not.toBeNull(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text); input.dispatchEvent(new Event('input', { bubbles: true }))
})
const savedQuery = async (text: string) => act(async () => {
 const input = document.querySelector<HTMLInputElement>('[aria-label="Search input history"]')!
 expect(input).not.toBeNull(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text); input.dispatchEvent(new Event('input', { bubbles: true }))
})
const historyCards = () => [...document.querySelectorAll<HTMLElement>('.focus-input-history__card')]
const historyButton = (label: string, scope: ParentNode = document) => [...scope.querySelectorAll<HTMLButtonElement>('button')].find(button =>
 (button.getAttribute('aria-label') ?? button.textContent?.trim()) === label)!
const historyFilter = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.focus-input-history button[aria-pressed]')].find(button =>
 (button.getAttribute('aria-label') ?? button.textContent ?? '').includes(label))!
async function disclose(details: HTMLDetailsElement) {
 expect(details).not.toBeNull()
 await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
}
const mockEmptyHistory = () => vi.spyOn(api.search, 'query').mockResolvedValue({
 mode: 'history', query: '', scope: {}, hits: [], nextCursor: null, budgetBytes: 1024 * 1024,
 coverage: { complete: true, examined: 0, totalSources: 0, completedSources: 0, remainingSources: 0, unavailableCount: 0, unavailable: [] }
} satisfies AgentMuxSearchPage)

async function mountTaskSearch() {
 const workspace = composerConfig.workspaces[0]!
 const parent = composerSession('root-job'), child = composerSession('child-job')
 const tabs = [parent, child].map(({ id }) => createWorkbenchTab('tab-' + id, {
  kind: 'agent', phase: 'attached', workspaceId: workspace.id, regionId: 'region-' + id, sessionId: id
 }))
 const onSelectContext = vi.fn(), onSelectLocation = vi.fn(), read = mockEmptyHistory()
 useAppStore.setState({ loading: false, mainSurface: 'agents', focusTaskLayout: 'list', config: composerConfig,
  sessions: [parent, child], agentNames: { [parent.id]: 'Compile', [child.id]: 'Tests for compile' },
  tabs: Object.fromEntries(tabs.map(tab => [tab.id, tab])), layouts: { [workspace.id]: createWorkspaceLayout('group', tabs.map(tab => tab.id)) },
  timelines: {}, agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } } })
 vi.spyOn(api.spatial, 'read').mockImplementation(async () => ({ schemaVersion: 1, revision: 1, graph: desktopSpatialGraph(useAppStore.getState(), []) }))
 vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [
  { hostId: child.hostId, agentSessionId: child.id, state: 'active', history: {
   providerId: child.providerId, executorId: child.executorId, workspacePath: child.workspacePath, createdAt: child.createdAt,
   creation: { createOperationId: 'spawn-child', initialPrompt: 'confirmed',
    createdBy: { agentSessionId: parent.id, owner: { kind: 'local' }, run: parent.control.run } }
  } }], warnings: [] })
 vi.spyOn(api.workspaces, 'appearance').mockResolvedValue({ kind: 'directory', icon: null })
 vi.spyOn(api.workspaces, 'listBranches').mockResolvedValue({ kind: 'not-a-git-repository', hostId: 'local', workspacePath: workspace.path })
 await initializeSpatialControlFixture()
 await dom.render(<GlobalFocusSurface workspaceOpen={false} onSelectContext={onSelectContext} onSelectLocation={onSelectLocation} />)
 const input = dom.container.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')!
 const press = async (key: string, options?: KeyboardEventInit) => {
  await act(async () => input.focus())
  return dom.press(key, options, input)
 }
 const active = () => document.getElementById(input.getAttribute('aria-activedescendant') ?? '')
 return { parent, child, press, input, active, onSelectContext, onSelectLocation, read }
}

it('keeps the highlighted search task when a better match arrives before Enter', async () => {
 const { parent, child, active, press, onSelectContext, read } = await mountTaskSearch()
 await query('compile')
 await press('ArrowDown')
 expect(active()?.dataset.sessionId).toBe(parent.id)
 await act(async () => useAppStore.setState({ agentNames: { [parent.id]: 'Retry compile', [child.id]: 'Compile' } }))
 await press('Enter')
 expect(onSelectContext.mock.calls).toEqual([[parent.id, undefined]])
 expect(active()?.dataset.sessionId).toBe(parent.id)
 await press('ArrowUp')
 expect(active()?.dataset.sessionId).toBe(child.id)
 expect(read).not.toHaveBeenCalled()
})

it('does not substitute a task or read history when the highlighted search task disappears', async () => {
 const { parent, child, active, input, press, onSelectContext, read } = await mountTaskSearch()
 await query('compile')
 await press('ArrowDown')
 expect(active()?.dataset.sessionId).toBe(parent.id)
 await act(async () => useAppStore.setState({ agentNames: { [parent.id]: 'Archived job', [child.id]: 'Tests for compile' } }))
 await press('Enter')
 expect(onSelectContext).not.toHaveBeenCalled()
 expect(read).not.toHaveBeenCalled()
 expect(input.getAttribute('aria-activedescendant')).toBeNull()
 await press('ArrowDown')
 expect(active()?.dataset.sessionId).toBe(child.id)
 await press('Enter')
 expect(onSelectContext.mock.calls).toEqual([[child.id, undefined]])
})

it('reveals a highlighted search task inside a collapsed creation branch before activation', async () => {
 const { parent, child, active, press, onSelectContext, read } = await mountTaskSearch()
 await query('compile')
 await dom.click('[aria-label="Collapse child tasks of Compile"]')
 expect(dom.container.querySelector('[data-session-id="child-job"]')).toBeNull()
 await press('ArrowDown')
 expect(active()?.dataset.sessionId).toBe(parent.id)
 await press('ArrowDown')
 expect(active()?.dataset.sessionId).toBe(child.id)
 expect(active()?.closest('[hidden], [inert]')).toBeNull()
 await dom.click('[aria-label="Collapse child tasks of Compile"]')
 expect(dom.container.querySelector('[data-session-id="child-job"]')).toBeNull()
 await press('Enter')
 expect(onSelectContext).not.toHaveBeenCalled()
 await press('ArrowUp')
 expect(active()?.dataset.sessionId).toBe(child.id)
 await press('Enter')
 expect(onSelectContext.mock.calls).toEqual([[child.id, undefined]])
 expect(read).not.toHaveBeenCalled()
})

it('keeps the expanded history record while navigating visible search segments', async () => {
 const { parent, press, active, onSelectContext, onSelectLocation, read } = await mountTaskSearch()
 const places = vi.spyOn(searchPresentation, 'focusSearchLocations')
 const reference = { hostId: parent.hostId, agentSessionId: parent.id, source: 'native' as const }
 read.mockResolvedValue({ mode: 'history', query: parent.id, scope: {}, nextCursor: null, budgetBytes: 1024 * 1024,
  coverage: { complete: true, examined: 1, totalSources: 1, completedSources: 1, remainingSources: 0, unavailableCount: 0, unavailable: [] },
  hits: [{ kind: 'history', reference: { ...reference, sourceHostId: parent.hostId }, page: {
   ...reference, kind: 'text', revision: 'a'.repeat(64), availability: 'available', order: 'newest-first', budgetBytes: 1024 * 1024,
   nativeSource: { providerId: 'generic', nativeSessionId: 'native-root' }, items: [{ kind: 'item', item: {
    id: 'reply', kind: 'assistant-message', contentParts: [{ kind: 'text', text: 'root-job complete' }]
   } }], nextCursor: null
  } }] })
 await query(parent.id)
 await press('Enter', { metaKey: true })
 const hit = dom.container.querySelector<HTMLDetailsElement>('.focus-history-hit')!
 await disclose(hit)
 expect(hit.textContent).toContain('root-job complete')
 await dom.click('[data-focus-search-segment="contexts"]')
 expect(hit.closest('[hidden]')).not.toBeNull()
 await press('ArrowDown')
 await press('Enter')
 expect(onSelectContext.mock.calls).toEqual([[parent.id, undefined]])
 expect(places).not.toHaveBeenCalled()
 await dom.click('[data-focus-search-segment="locations"]')
 expect(places).toHaveBeenCalled()
 places.mockClear()
 await press('ArrowDown')
 expect(active()?.classList.contains('focus-location-choice')).toBe(true)
 expect(places).not.toHaveBeenCalled()
 await press('Enter')
 expect(onSelectLocation).toHaveBeenCalledWith(expect.objectContaining({ regionId: 'region-root-job' }))
 await dom.click('[data-focus-search-segment="history"]')
 expect(read).toHaveBeenCalledTimes(1)
 expect(dom.container.querySelector('.focus-history-hit')).toBe(hit)
 expect(hit.open).toBe(true)
 expect(hit.closest('[hidden]')).toBeNull()
})

it('one result area retains every exact location and exposes full provenance only through its details', async () => {
 const locations = ['first', 'second'].map(groupId => ({ address: JSON.stringify(['workspace', groupId, 'original-tab', 'original-region']), name: 'original-region', kind: 'agent', sessionId: 'same-session',
  reference: { displayWorkspaceId: 'workspace', groupId, tabId: 'original-tab', regionId: 'original-region' } }))
 const selected = vi.fn(), read = vi.fn(), sources = [source('host-a'), source('host-b')]
 await dom.render(<FocusSearchLocations result={result({ locations, sources, unplaced: [{ kind: 'region', id: 'unplaced-original', name: 'unplaced-original' }] })} onSelect={selected} onRead={read}
  nameLocation={() => 'Readable original task'} nameSource={source => source.hostId === 'host-a' ? 'First retained task' : 'Second retained task'} describeLocation={location => 'Original project · ' + location.reference.groupId} />)
 expect(dom.container.querySelectorAll('.focus-search-results')).toHaveLength(1)
 expect(dom.container.querySelectorAll('.focus-search-locations')).toHaveLength(1)
 expect(dom.container.querySelectorAll('[data-focus-search-result]')).toHaveLength(5)
 const groupHeader = dom.container.querySelector('.focus-search-location-group__header')!
 expect(groupHeader).not.toBeNull()
 expect(groupHeader.querySelector('.focus-search-location-group__title')?.textContent).toBe('Readable original task')
 expect(groupHeader.querySelector('.focus-search-location-group__count')?.textContent).toBe('2 locations')
 const buttons = [...dom.container.querySelectorAll<HTMLButtonElement>('.focus-location-choice')]
 expect(buttons).toHaveLength(2); expect(buttons[1]!.querySelector('strong')!.textContent).toBe('Original project · second')
 expect(selected).not.toHaveBeenCalled(); expect(read).not.toHaveBeenCalled()
 await click(buttons[1]!); expect(selected.mock.calls).toEqual([[locations[1]]])
 for (const location of locations) {
  const row = [...dom.container.querySelectorAll<HTMLElement>('[data-focus-search-address]')].find(row => row.dataset.focusSearchAddress === location.address)!
  const details = row.querySelector('details')!; expect(details.open).toBe(false)
  expect(details.textContent).toContain(location.address); expect(details.textContent).toContain(location.reference.groupId)
 }
 const unplaced = dom.container.querySelector('[data-focus-search-result="unplaced"]')!
 expect(unplaced.querySelector('strong')!.textContent).toBe('Region'); expect(unplaced.querySelector('details')!.textContent).toContain('unplaced-original')
 const retained = [...dom.container.querySelectorAll<HTMLElement>('[data-focus-search-result="conversation"]')]
 expect(retained.map(row => row.querySelector('strong')!.textContent)).toEqual(['First retained task', 'Second retained task'])
 for (let index = 0; index < retained.length; index++) {
  const details = retained[index]!.querySelector('details')!; expect(details.open).toBe(false)
  for (const fact of [sources[index]!.hostId, 'retained-shared', sources[index]!.hostId + '-current', sources[index]!.hostId + '-observed', sources[index]!.hostId + '-previous', sources[index]!.history!.workspacePath]) expect(details.textContent).toContain(fact)
  await act(async () => { details.open = true }); expect(details.open).toBe(true)
  expect([...details.querySelectorAll('dl > div')].find(row => row.querySelector('dt')?.textContent === 'Workspace')?.querySelector('dd')?.textContent).toBe(sources[index]!.history!.workspacePath)
 }
 await click(retained[1]!.querySelector('button')!); expect(read.mock.calls).toEqual([[sources[1], retained[1]!.querySelector('button'), 'Second retained task']])
})

it('missing friendly metadata keeps technical defaults in details instead of promoting them to titles', async () => {
 const location = { address: 'original-address', name: 'original-tab', kind: 'agent', sessionId: 'original-session', reference: { displayWorkspaceId: 'workspace', groupId: 'group', tabId: 'original-tab', regionId: 'original-region' } }
 await dom.render(<FocusSearchLocations result={result({ locations: [location], sources: [source('host-a')] })} onSelect={() => {}} describeLocation={() => 'Original source'} nameLocation={() => ''} nameSource={() => 'retained-shared'} />)
 expect(dom.container.querySelector('.focus-location-choice strong')?.textContent).toBe('Agent')
 expect(dom.container.querySelector('.focus-location-choice small')?.textContent).toBe('Original source')
 expect(dom.container.querySelector('[data-focus-search-result="conversation"] strong')?.textContent).toBe('Recorded conversation')
 expect(dom.container.querySelector('[data-focus-search-result="location"] details')?.textContent).toContain('original-tab')
 expect(dom.container.querySelector('[data-focus-search-result="conversation"] details')?.textContent).toContain('retained-shared')
 const toggle = dom.container.querySelector<HTMLButtonElement>('.focus-search-results__toggle')!
 expect(toggle.getAttribute('aria-expanded')).toBe('true')
 await click(toggle)
 expect(toggle.getAttribute('aria-expanded')).toBe('false')
 expect(dom.container.querySelector('.focus-search-locations')).toBeNull()
 await click(toggle)
 expect(toggle.getAttribute('aria-expanded')).toBe('true')
 expect(dom.container.querySelector('.focus-search-locations')).not.toBeNull()
})

it('actual Global search uses the exact current Region name and keeps retained names partitioned by Host', async () => {
 const search = vi.spyOn(focusSearch, 'searchFocus')
 const workspace = composerConfig.workspaces[0]!, session = composerSession('live-original')
 const tab = createWorkbenchTab('live-tab', { kind: 'agent', phase: 'attached', workspaceId: workspace.id, regionId: 'live-region', sessionId: session.id })
 const sources = [source('host-a'), source('host-b')]
 useAppStore.setState({ loading: false, mainSurface: 'agents', config: composerConfig, sessions: [session], agentNames: { [session.id]: 'Readable live task', 'retained-shared': 'Wrong local same-ID name' },
  tabs: { [tab.id]: tab }, layouts: { [workspace.id]: createWorkspaceLayout('live-group', [tab.id]) }, timelines: {},
  agentFocus: { execution: { sessionId: null, history: sources.map((source, index) => ({ sessionId: source.agentSessionId, focusedAt: index + 1,
   identity: { hostId: source.hostId, kind: 'agent' as const, providerId: source.history!.providerId, name: index ? 'Remote second task' : 'Remote first task', workspacePath: source.history!.workspacePath } })) }, pmo: { sessionId: null } } })
 vi.spyOn(api.spatial, 'read').mockImplementation(async () => ({ schemaVersion: 1, revision: 1, graph: desktopSpatialGraph(useAppStore.getState(), []) }))
 vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources, warnings: [] })
 vi.spyOn(api.workspaces, 'appearance').mockResolvedValue({ kind: 'directory', icon: null })
 vi.spyOn(api.workspaces, 'listBranches').mockResolvedValue({ kind: 'not-a-git-repository', hostId: 'local', workspacePath: workspace.path })
 await initializeSpatialControlFixture(); await dom.render(<GlobalFocusSurface />)
 expect(dom.container.querySelector('[data-session-id="live-original"]')).not.toBeNull()
 await query('   ')
 expect(search).not.toHaveBeenCalled()
 await query('live-original')
 expect(search).toHaveBeenCalled()
 expect(dom.container.querySelector('[data-focus-search-segment="contexts"]')?.getAttribute('aria-selected')).toBe('true')
 await click(dom.container.querySelector<HTMLButtonElement>('[data-focus-search-segment="locations"]')!)
 expect(dom.container.querySelector('.focus-location-choice strong')?.textContent).toBe('Readable live task')
 await query('retained-shared')
 expect(dom.container.querySelector('[data-focus-search-segment="history"]')?.getAttribute('aria-selected')).toBe('true')
 expect([...dom.container.querySelectorAll('[data-focus-search-result="conversation"] strong')].map(node => node.textContent)).toEqual(['Remote first task', 'Remote second task'])
 expect(dom.container.querySelector('.focus-search-results')?.textContent).not.toContain('Wrong local same-ID name')
 await act(async () => useAppStore.setState(state => ({ agentFocus: { ...state.agentFocus, execution: { ...state.agentFocus.execution, history: state.agentFocus.execution.history.map((entry, index) => ({ ...entry, identity: { ...entry.identity!, name: index ? '' : entry.sessionId } })) } } })))
 expect([...dom.container.querySelectorAll('[data-focus-search-result="conversation"] strong')].map(node => node.textContent)).toEqual(['Recorded conversation', 'Recorded conversation'])
 search.mockClear()
 await query('')
 expect(search).not.toHaveBeenCalled()
 expect(dom.container.querySelector('.focus-search-results')).toBeNull()
 expect(dom.container.querySelector('[data-session-id="live-original"]')).not.toBeNull()
})

it('drafts and queue remain readable and copy-only with unknown keys and original image references intact', async () => {
 const draft = 'Unassociated original draft 中🙂\n  exact end  ', text = 'queued image\n  exact end  '
 const image = { start: 0, end: 6, bodyRevision: fileUploadRevision(new TextEncoder().encode(text)), upload: { hostId: 'original-host', agentSessionId: 'original-agent', expectedRun: { runId: 'original-run' }, operationId: 'original-upload', name: 'photo.png', mimeType: 'image/png', byteLength: 4, revision: 'sha256:' + '0'.repeat(64) } }
 const queue: AgentSteerQueueEntry = { operationId: 'original-input', text, inputImages: [image], status: 'deferred', archived: true, awaitingExplicitSend: true,
  directInputControl: { kind: 'agent', hostId: 'original-host', agentSessionId: 'original-agent', run: { runId: 'original-run' } } }
 useAppStore.setState({ sessions: [], tabs: {}, agentComposerDrafts: { 'orphan-original-region': draft }, agentSteerQueues: { 'original-agent': [queue] } })
 const before = { drafts: useAppStore.getState().agentComposerDrafts, queues: useAppStore.getState().agentSteerQueues }
 mockEmptyHistory()
 const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
 const submit = vi.spyOn(api.sessions, 'submitPrompt'), reopen = vi.spyOn(api.sessions, 'reopen'), stop = vi.spyOn(api.sessions, 'stop')
 await dom.render(<FocusScanActions order="priority" onOrderChange={() => {}} />)
 const trigger = dom.container.querySelector<HTMLButtonElement>('[aria-label="Drafts"]')!; expect(trigger).not.toBeNull(); expect(trigger.querySelector('svg')).not.toBeNull()
 await click(trigger)
 expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Input history')
 expect(historyFilter('Drafts').getAttribute('aria-pressed')).toBe('true')
 expect(historyCards()).toHaveLength(1)
 await click(historyFilter('All inputs'))
 const rows = historyCards(); expect(rows).toHaveLength(2)
 expect(document.querySelector('.focus-input-history__card pre')).toBeNull()
 const draftRow = rows.find(row => row.querySelector('summary')?.textContent?.includes('Unassociated original draft'))!
 const queuedRow = rows.find(row => row !== draftRow)!
 for (const row of rows) await disclose(row.querySelector('details')!)
 expect(draftRow.querySelector('pre')!.textContent).toBe(draft)
 expect(historyButton('Continue writing', draftRow)).toBeUndefined()
 expect(queuedRow.querySelector('[aria-label="保存到今日日记"]')).toBeNull()
 await click(historyButton('Copy original', draftRow)); expect(copy).toHaveBeenLastCalledWith(draft)
 await click(historyButton('Copy original', queuedRow))
 expect(expandComposerInput(copy.mock.calls.at(-1)![0])).toEqual({ text, inputImages: [image] })
 expect(useAppStore.getState().agentComposerDrafts).toBe(before.drafts); expect(useAppStore.getState().agentSteerQueues).toBe(before.queues)
 expect(submit).not.toHaveBeenCalled(); expect(reopen).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled()
})

it('input history search keeps archive paging explicit and presents attachments without raw paths', async () => {
 const earlier = archivedInput('earlier-design', 'Earlier design note')
 const read = vi.spyOn(api.ui, 'readWorkbenchInputArchive')
  .mockResolvedValueOnce({ entries: [], nextCursor: 'earlier-page' })
  .mockResolvedValueOnce({ entries: [{ ownerKey: 'original-agent', entry: earlier }], nextCursor: null })
 useAppStore.setState({ sessions: [], tabs: {}, agentSteerQueues: {},
  agentComposerDrafts: { 'orphan-original-region': '@' + fixturePath('retained-draft-home/.agentmux/pasted/paste-example.png') + '   message tool\n refinement' } })
 const submit = vi.spyOn(api.sessions, 'submitPrompt'), search = mockEmptyHistory()
 await dom.render(<FocusScanActions order="priority" onOrderChange={() => {}} />)
 await click(dom.container.querySelector<HTMLButtonElement>('[aria-label="Drafts"]')!)
 expect(read).toHaveBeenCalledExactlyOnceWith({ limit: 30 })
 const [card] = historyCards()
 expect(card?.textContent).toContain('message tool refinement')
 expect(card?.textContent).toContain('paste-example.png')
 expect(card?.querySelector('summary')?.textContent).not.toContain(fixturePath('retained-draft-home'))
 await click(historyFilter('All inputs'))

 await savedQuery('Earlier design')
 expect(historyCards()).toHaveLength(0)
 expect(historyButton('Load earlier local inputs')).toBeDefined()
 expect(read).toHaveBeenCalledExactlyOnceWith({ limit: 30 })
 await click(historyButton('Load earlier local inputs'))
 expect(read).toHaveBeenLastCalledWith({ limit: 30, after: 'earlier-page' })
 await vi.waitFor(() => expect(historyCards()[0]?.textContent).toContain('Earlier design note'))

 await savedQuery('')
 expect(historyCards()).toHaveLength(2)
 await savedQuery('paste-example.png')
 expect(historyCards()).toHaveLength(1)
 expect(historyCards()[0]?.textContent).toContain('message tool refinement')
 expect(read).toHaveBeenCalledTimes(2)
 expect(search).toHaveBeenCalledTimes(1)
 expect(submit).not.toHaveBeenCalled()
})

it('Continue opens only the exact eligible draft location while orphan and archived inputs stay copy-only', async () => {
 const workspace = composerConfig.workspaces[0]!, session = composerSession('draft-location')
 const tab = createWorkbenchTab('draft-tab', { kind: 'agent', phase: 'attached', workspaceId: workspace.id, regionId: 'draft-region', sessionId: session.id })
 const archived: AgentSteerQueueEntry = { operationId: 'copy-only-archive', text: 'Copy only archive', status: 'deferred', archived: true,
  directInputControl: { kind: 'agent', hostId: 'original-host', agentSessionId: 'original-agent', run: { runId: 'original-run' } } }
 useAppStore.setState({ config: composerConfig, activeWorkspaceId: workspace.id, sessions: [session], tabs: { [tab.id]: tab },
  layouts: { [workspace.id]: createWorkspaceLayout('draft-group', [tab.id]) }, agentSteerQueues: { 'original-agent': [archived] },
  agentComposerDrafts: { 'draft-region': 'Exact original draft', 'orphan-region': 'Orphan original draft' },
  workbenchSpaceSelection: { workspaceId: workspace.id, spaceId: null, zoneId: null, topicId: null, groupId: 'draft-group', tabId: tab.id, regionId: 'draft-region' } })
 mockEmptyHistory()
 const openLocation = vi.fn(() => true), submit = vi.spyOn(api.sessions, 'submitPrompt'), reopen = vi.spyOn(api.sessions, 'reopen')
 await dom.render(<FocusScanActions order="priority" onOrderChange={() => {}} onOpenLocation={openLocation} />)
 await click(dom.container.querySelector<HTMLButtonElement>('[aria-label="Drafts"]')!)
 await click(historyFilter('All inputs'))
 const rows = historyCards(); expect(rows).toHaveLength(3)
 const exact = rows.find(row => row.querySelector('summary')?.textContent?.includes('Exact original draft'))!
 const copyOnly = rows.filter(row => row !== exact)
 const continueButton = historyButton('Continue writing', exact)
 expect(continueButton).toBeDefined()
 for (const row of copyOnly) expect(historyButton('Continue writing', row)).toBeUndefined()
 await click(continueButton)
 expect(openLocation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ displayWorkspaceId: workspace.id, groupId: 'draft-group', tabId: tab.id, regionId: 'draft-region' }))
 expect(document.querySelector('[role="dialog"]')).toBeNull()
 expect(useAppStore.getState().agentComposerDrafts).toMatchObject({ 'draft-region': 'Exact original draft', 'orphan-region': 'Orphan original draft' })
 expect(useAppStore.getState().agentSteerQueues['original-agent']).toEqual([archived])
 expect(submit).not.toHaveBeenCalled(); expect(reopen).not.toHaveBeenCalled()
})

it.each(['session', 'presentation'] as const)('continues the %s draft through its original Agent even when the Region has another ID', async kind => {
 const workspace = composerConfig.workspaces[0]!, session = composerSession('draft-owner')
 if (kind === 'presentation') session.control.agentSessionId = 'core-session'
 const tab = createWorkbenchTab('original-tab', { kind: 'agent', phase: 'attached', workspaceId: workspace.id,
  regionId: 'original-region', sessionId: session.id })
 const drafts = { [session.id]: 'Original unfinished draft', orphan: 'Other unfinished draft' }
 useAppStore.setState({ config: composerConfig, activeWorkspaceId: workspace.id, sessions: [session], tabs: { [tab.id]: tab },
  agentNames: { [session.id]: 'Original Agent name' },
  layouts: { [workspace.id]: createWorkspaceLayout('original-group', [tab.id]) }, agentComposerDrafts: drafts,
  workbenchSpaceSelection: { workspaceId: workspace.id, spaceId: null, zoneId: null, topicId: null, groupId: 'original-group',
    tabId: tab.id, regionId: 'original-region' } })
 const graph = desktopSpatialGraph(useAppStore.getState(), [])
 vi.spyOn(workbench, 'currentCoreSpatialGraph').mockReturnValue(graph)
 mockEmptyHistory()
 const open = vi.fn(() => true), submit = vi.spyOn(api.sessions, 'submitPrompt'), reopen = vi.spyOn(api.sessions, 'reopen')
 await dom.render(<FocusScanActions order="priority" onOrderChange={() => {}} onOpenLocation={open} />)
 await click(dom.container.querySelector<HTMLButtonElement>('[aria-label="Drafts"]')!)
 const original = historyCards().find(row => row.textContent?.includes(drafts[session.id]!))!
 expect(original.querySelector('.focus-input-history__agent')?.getAttribute('title')).toBe(`local / ${session.control.agentSessionId}`)
 expect(original.querySelector('.focus-input-history__agent')?.textContent).toContain('Original Agent name')
 const button = historyButton('Continue writing', original)
 expect(button).toBeDefined()
 await click(button)
 expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ displayWorkspaceId: workspace.id, groupId: 'original-group',
  tabId: tab.id, regionId: 'original-region' }))
 expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
 expect(document.querySelector('[role="dialog"]')).toBeNull()
 await dom.render(<AgentSessionComposer sessionId={session.id} />)
 expect(dom.editorText()).toBe(drafts[session.id])
 await act(async () => { (dom.editor() as HTMLElement & { editor: import('@tiptap/core').Editor }).editor.commands.insertContent('!') })
 expect(dom.draft(session.id)).toContain('!')
 expect(dom.draft('original-region')).toBeUndefined()
 expect(dom.draft('orphan')).toBe(drafts.orphan)
 expect(submit).not.toHaveBeenCalled()
 expect(reopen).not.toHaveBeenCalled()
})

it('keeps ambiguous draft targets copyable and rechecks unique Session locations as the layout changes', async () => {
 const workspace = composerConfig.workspaces[0]!, session = composerSession('shared-draft')
 const makeTab = (id: string) => createWorkbenchTab(`tab-${id}`, {
  kind: 'agent', phase: 'attached', workspaceId: workspace.id, regionId: `region-${id}`, sessionId: session.id
 })
 const first = makeTab('first'), second = makeTab('second')
 const drafts = { [session.id]: 'Keep shared draft' }
 useAppStore.setState({ config: composerConfig, activeWorkspaceId: workspace.id, sessions: [session],
  tabs: { [first.id]: first, [second.id]: second }, layouts: { [workspace.id]: createWorkspaceLayout('group', [first.id, second.id]) },
  agentComposerDrafts: drafts })
 const graph = desktopSpatialGraph(useAppStore.getState(), [])
 const target = { hostId: session.hostId, agentSessionId: session.control.agentSessionId }
 expect(localRetainedInputs(drafts, {}, graph)[0]?.target).toEqual(target)
 const conflicting = structuredClone(graph)
 conflicting.regions[1]!.execution!.hostId = 'other-host'
 expect(localRetainedInputs(drafts, {}, conflicting)[0]?.target).toBeUndefined()
 vi.spyOn(workbench, 'currentCoreSpatialGraph').mockReturnValue(graph)
 mockEmptyHistory()
 const open = vi.fn(), copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue()
 await dom.render(<FocusScanActions order="priority" onOrderChange={() => {}} onOpenLocation={open} />)
 await click(dom.container.querySelector<HTMLButtonElement>('[aria-label="Drafts"]')!)
 const row = historyCards()[0]!
 expect(historyButton('Continue writing', row)).toBeUndefined()
 await disclose(row.querySelector('details')!)
 await click(historyButton('Copy original', row))
 expect(copy).toHaveBeenCalledExactlyOnceWith(drafts[session.id])
 await act(async () => useAppStore.setState({ tabs: { [first.id]: first },
  layouts: { [workspace.id]: createWorkspaceLayout('group', [first.id]) } }))
 expect(historyButton('Continue writing', row)).toBeDefined()
 expect(open).not.toHaveBeenCalled()
 expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
})

it('associates the Mote of the original Session draft without guessing among distinct Motes', () => {
 const graph = desktopSpatialGraph(useAppStore.getState(), [])
 const directoryPath = composerConfig.workspaces[0]!.path
 for (const id of ['first', 'second']) {
  const entry = { tabId: `tab-${id}`, regionId: `region-${id}`, zoneId: `zone-${id}`, spaceId: `mote-${id}` }
  graph.spaces.push({ kind: 'mote', spaceId: entry.spaceId, name: entry.spaceId, hostId: 'local', directoryPath, projectId: null })
  graph.bindings.push({ zoneId: entry.zoneId, spaceId: entry.spaceId })
  graph.tabs.push({ tabId: entry.tabId, workspaceId: 'workspace', zoneId: entry.zoneId, name: null, regionIds: [entry.regionId] })
  graph.regions.push({ kind: 'agent', regionId: entry.regionId, tabId: entry.tabId, agentSessionId: 'shared-draft',
    runId: 'run', execution: { hostId: 'local', cwd: directoryPath } })
  const { drafts } = inputHistoryMotes(graph)
  expect(drafts.get(entry.regionId)).toBe(entry.spaceId)
  expect(drafts.get('shared-draft')).toBe(id === 'first' ? entry.spaceId : null)
 }
})

it('an exactly scoped empty shelf keeps the all-inputs route and unknown association honest', async () => {
 useAppStore.setState({ sessions: [], agentComposerDrafts: { 'unknown-region': 'Original draft' }, agentSteerQueues: {} })
 await dom.render(<LocalRetainedInputDetails target={{ hostId: 'missing-host', agentSessionId: 'missing-agent' }} />)
 await disclose(dom.container.querySelector('details')!)
 expect(dom.container.querySelector('.local-input-record')).toBeNull()
 expect(dom.container.textContent).toContain('No exactly associated local inputs')
 expect(dom.container.textContent).toContain('Input history is available from Focus actions')
})

it('supports search clear button and Escape clearing, and displays confirmed Mote space and zone-relative file names', async () => {
 const scratch = { ...scratchWorkspace, name: 'Scratch' }
 const topicId = 'launcher:pmo-partner'
 const topic = moteTopic(topicId, 'PMO Partner', true)
 const dirName = scratchTopicDirectoryName(topicId)
 const moteFileTab = createWorkbenchTab('mote-file-tab', { kind: 'file', workspaceId: SCRATCH_WORKSPACE_ID, regionId: 'mote-file-region', path: `${dirName}/SOUL.md` })
 moteFileTab.topicId = topicId
 const moteSession = moteAgent('mote-agent-1', topicId)
 const moteAgentTab = createWorkbenchTab('mote-agent-tab', { kind: 'agent', phase: 'attached', workspaceId: SCRATCH_WORKSPACE_ID, regionId: 'mote-agent-region', sessionId: moteSession.id })
 moteAgentTab.topicId = topicId
 useAppStore.setState({
  loading: false, mainSurface: 'agents',
  config: { ...composerConfig, workspaces: [...composerConfig.workspaces, scratch] },
  sessions: [moteSession], agentNames: { [moteSession.id]: 'Mote coordinator task' },
  tabs: { [moteFileTab.id]: moteFileTab, [moteAgentTab.id]: moteAgentTab },
  layouts: { [SCRATCH_WORKSPACE_ID]: createWorkspaceLayout('scratch-group', [moteFileTab.id, moteAgentTab.id]) },
  scratchTopicSnapshots: { [SCRATCH_WORKSPACE_ID]: { scope: scratchTopicsScope(scratch), revision: 0, topics: [topic], error: null, reading: false } },
  timelines: {}, agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } }
 })
 vi.spyOn(api.spatial, 'read').mockImplementation(async () => ({ schemaVersion: 1, revision: 1, graph: desktopSpatialGraph(useAppStore.getState(), [topic]) }))
 vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [], warnings: [] })
 vi.spyOn(api.workspaces, 'appearance').mockResolvedValue({ kind: 'directory', icon: null })
 vi.spyOn(api.workspaces, 'listBranches').mockResolvedValue({ kind: 'not-a-git-repository', hostId: 'local', workspacePath: scratch.path })
 await initializeSpatialControlFixture([topic]); await dom.render(<GlobalFocusSurface workspaceOpen={false} />)

 const input = dom.container.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')!
 expect(dom.container.querySelector('.focus-search-clear')).toBeNull()
 await query('PMO Partner')
 const clearButton = dom.container.querySelector<HTMLButtonElement>('.focus-search-clear')!
 expect(clearButton).not.toBeNull()
 expect(dom.container.querySelector('.focus-search-history-trigger__label')?.textContent).toBe('History')
 expect(dom.container.querySelector('.focus-coordination-results__body')).not.toBeNull()
 expect(dom.container.querySelector('.focus-coordination-results > header')?.textContent).not.toContain('Independent coordination focus')
 expect(dom.container.querySelector('.focus-coordination-results [data-focus-mote-id]')?.textContent).toContain('PMO Partner')
 await click(dom.container.querySelector<HTMLButtonElement>('[data-focus-search-segment="locations"]')!)
 const locationRows = [...dom.container.querySelectorAll<HTMLElement>('[data-focus-search-result="location"]')]
 const fileRow = locationRows.find(row => row.textContent?.includes('SOUL.md'))!
 expect(fileRow).toBeDefined()
 expect(fileRow.querySelector('.focus-location-choice strong')?.textContent).toBe('SOUL.md')
 expect(fileRow.querySelector('.focus-search-match-cue')?.textContent).toBe('Mote: PMO Partner')
 expect(fileRow.querySelector('.focus-location-choice small')?.textContent).toContain('PMO Partner')
 expect(fileRow.querySelector('.focus-location-choice small')?.textContent).not.toContain('Scratch')
 expect(fileRow.querySelector('details')?.textContent).toContain(`${dirName}/SOUL.md`)

 await click(clearButton)
 expect(input.value).toBe('')
 expect(document.activeElement).toBe(input)
 expect(dom.container.querySelector('.focus-search-segments')).toBeNull()
 expect(dom.container.querySelector('.focus-search-results')).toBeNull()

 await query('PMO Partner')
 expect(dom.container.querySelector('.focus-search-segments')).not.toBeNull()
 await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
 expect(input.value).toBe('')
 expect(dom.container.querySelector('.focus-search-segments')).toBeNull()
 expect(dom.container.querySelector('.focus-search-results')).toBeNull()
})

it('caps Mote coordination to top 6 prioritized cards when project lanes also match, shows Mote footer tags, and supports collapse/expand + link copy', async () => {
 const scratch = { ...scratchWorkspace, name: 'Scratch' }
 const projectWorkspace = composerConfig.workspaces[0]!
 const pmoTopic = moteTopic('launcher:pmo-alpha', 'Alpha Mote', true)
 const opsTopic = moteTopic('launcher:ops-beta', 'Beta Mote', true)
 const execSession = { ...composerSession('exec-shared'), workspacePath: projectWorkspace.path }
 const now = Date.now()
 const moteSessions = Array.from({ length: 8 }, (_, index) => {
  const topic = index < 4 ? pmoTopic : opsTopic
  const state = index === 7 ? 'waiting' as const : index === 6 ? 'working' as const : 'done' as const
  const status = { state, source: 'native-hook' as const, observedAt: now - (8 - index) * 1000 }
  return { ...moteAgent(`mote-agent-${index}`, topic.id), status, semanticStatus: { ...status, stateEnteredAt: now - (8 - index) * 1000 } }
 })
 const execTab = createWorkbenchTab('exec-tab', { kind: 'agent', phase: 'attached', workspaceId: projectWorkspace.id, regionId: 'exec-region', sessionId: execSession.id })
 const moteTabs = moteSessions.map((session, index) => {
  const tab = createWorkbenchTab(`mote-tab-${index}`, { kind: 'agent', phase: 'attached', workspaceId: SCRATCH_WORKSPACE_ID, regionId: `mote-region-${index}`, sessionId: session.id })
  tab.topicId = index < 4 ? pmoTopic.id : opsTopic.id
  return tab
 })
 const agentNames: Record<string, string> = { [execSession.id]: 'Shared rollout task' }
 for (let i = 0; i < moteSessions.length; i++) agentNames[moteSessions[i]!.id] = `Shared coordination ${i}`
 useAppStore.setState({
  loading: false, mainSurface: 'agents',
  config: { ...composerConfig, workspaces: [...composerConfig.workspaces, scratch] },
  sessions: [execSession, ...moteSessions], agentNames,
  tabs: Object.fromEntries([execTab, ...moteTabs].map(tab => [tab.id, tab])),
  layouts: {
   [projectWorkspace.id]: createWorkspaceLayout('exec-group', [execTab.id]),
   [SCRATCH_WORKSPACE_ID]: createWorkspaceLayout('mote-group', moteTabs.map(t => t.id))
  },
  scratchTopicSnapshots: { [SCRATCH_WORKSPACE_ID]: { scope: scratchTopicsScope(scratch), revision: 0, topics: [pmoTopic, opsTopic], error: null, reading: false } },
  timelines: {}, agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } }
 })
 vi.spyOn(api.spatial, 'read').mockImplementation(async () => ({ schemaVersion: 1, revision: 1, graph: desktopSpatialGraph(useAppStore.getState(), [pmoTopic, opsTopic]) }))
 vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [], warnings: [] })
 vi.spyOn(api.workspaces, 'appearance').mockResolvedValue({ kind: 'directory', icon: null })
 vi.spyOn(api.workspaces, 'listBranches').mockResolvedValue({ kind: 'not-a-git-repository', hostId: 'local', workspacePath: projectWorkspace.path })
 const copySpy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
 await initializeSpatialControlFixture([pmoTopic, opsTopic])
 await dom.render(<GlobalFocusSurface workspaceOpen={false} />)

 await query('Shared')
 // Mote coordination is capped to 6 cards because execution project lane also matches; attention & working cards come first.
 const moteCards = () => [...dom.container.querySelectorAll<HTMLElement>('.focus-coordination-results [data-session-id]')].map(node => node.dataset.sessionId)
 expect(moteCards()).toHaveLength(6)
 expect(moteCards()[0]).toBe('mote-agent-7') // waiting -> attention
 expect(moteCards()[1]).toBe('mote-agent-6') // working -> working
 expect(dom.container.querySelector('.focus-coordination-results__count')?.textContent).toBe('6 / 8')
 // Card footer tags show confirmed Mote names.
 const footerTags = [...dom.container.querySelectorAll('.focus-coordination-results [data-focus-mote-id]')].map(node => node.textContent)
 expect(footerTags).toContain('Beta Mote')
 expect(footerTags).toContain('Alpha Mote')
 // Expand remaining 2 reveals all 8 cards.
 const expandBtn = dom.container.querySelector<HTMLButtonElement>('[data-focus-mote-expand]')!
 expect(expandBtn.textContent).toContain('Expand remaining 2')
 await click(expandBtn)
 expect(moteCards()).toHaveLength(8)
 expect(dom.container.querySelector('.focus-coordination-results__count')?.textContent).toBe('8')
 // Header toggle collapses and re-expands Mote coordination.
 const headerToggle = dom.container.querySelector<HTMLButtonElement>('.focus-coordination-results__toggle')!
 expect(headerToggle.getAttribute('aria-expanded')).toBe('true')
 await click(headerToggle)
 expect(headerToggle.getAttribute('aria-expanded')).toBe('false')
 expect(dom.container.querySelector('.focus-coordination-results__body')).toBeNull()
 await click(headerToggle)
 expect(headerToggle.getAttribute('aria-expanded')).toBe('true')
 expect(moteCards()).toHaveLength(8)

 // Locations segment highlights title match with <mark> and copies amux:// link.
 await click(dom.container.querySelector<HTMLButtonElement>('[data-focus-search-segment="locations"]')!)
 const marks = [...dom.container.querySelectorAll('.focus-search-locations mark.focus-search-highlight')]
 expect(marks.length).toBeGreaterThan(0)
 expect(marks[0]!.textContent).toBe('Shared')
 const copyBtn = dom.container.querySelector<HTMLButtonElement>('.focus-search-copy-link')!
 expect(copyBtn.dataset.focusSearchCopy).toMatch(/^amux:\/\/agent\//)
 await click(copyBtn)
 expect(copySpy).toHaveBeenCalledWith(copyBtn.dataset.focusSearchCopy)
 await vi.waitFor(() => expect(copyBtn.dataset.copied).toBe('true'))
})
