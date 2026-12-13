import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act, Profiler } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentCatalogEntry } from '@agentmux/core'
import { createWorkspaceLayout } from '@agentmux/layout'
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }))
import { NewTabSurface } from '../src/renderer/src/components/NewTabSurface'
import { useAppStore } from '../src/renderer/src/store'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { api } from '../src/renderer/src/lib/api'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { encodeSemanticReference, expandSemanticReferences } from '@agentmux/client-ui/composer-semantic-reference'
import { agentCreationFixture } from './helpers/agent-creation-fixture'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const launcherInitial = useLauncherState.getState()
const persistenceOptions = useAppStore.persist.getOptions()
const tabId = 'input-launcher'
const regionId = 'input-region'
const providerCatalog = [
  { id: 'codex', launchOptions: [{ id: 'mode', label: 'Mode', choices: [{ id: 'review', label: 'Review mode' }] }] },
  { id: 'alternate', launchOptions: [{ id: 'mode', label: 'Mode', choices: [{ id: 'inspect', label: 'Inspect mode' }] }] }
]

beforeEach(() => {
  useLauncherState.setState({ sections: {}, drafts: {}, executors: {}, moteTopicId: null })
  useAppStore.setState({ config: { ...composerConfig, executors: { ...composerConfig.executors,
    alternate: { ...composerConfig.executors.codex!, label: 'Alternate', providerId: 'alternate' } } },
    activeWorkspaceId: 'workspace', tabs: { [tabId]: createWorkbenchTab(tabId, { regionId, kind: 'launcher', workspaceId: 'workspace' }) },
    layouts: { workspace: createWorkspaceLayout('input-group', [tabId]) },
    agentComposerDrafts: { [regionId]: 'Keep the complete request' }, launcherNameDrafts: {}, launcherOptionDrafts: {},
    warmTerminals: {}, detectExecutors: vi.fn().mockResolvedValue(undefined), prewarmTerminal: vi.fn(),
    providerCatalogsByHost: { local: providerCatalog as AgentCatalogEntry[] }, executorDetections: {}, pendingAgentLaunches: {},
    recoveryCandidates: [], error: null, errorNoticeContext: null })
})
afterEach(async () => {
  await act(async () => useLauncherState.setState(launcherInitial, true))
  useAppStore.persist.setOptions(persistenceOptions)
})

function RegionOwner() {
  const kind = useAppStore(state => state.tabs[tabId]?.regions[regionId]?.kind)
  return kind === 'launcher'
    ? <NewTabSurface tabGroupId="input-group" tabId={tabId} regionId={regionId} />
    : <div data-pending-owner />
}
async function options() {
  if (!document.querySelector('.launch-refine__panel')) await dom.click('[aria-label="Launch options"]')
}
function modeButton() {
  const button = document.querySelector<HTMLButtonElement>('button[aria-label="Mode"][aria-haspopup="listbox"]')
  expect(button).not.toBeNull()
  return button!
}
async function selectMode(value: 'review' | 'inspect') {
  await options()
  await act(async () => modeButton().click())
  const choice = document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="Mode"] [role="option"][data-value="${value}"]`)
  expect(choice).not.toBeNull()
  await act(async () => choice!.click())
  expect(modeButton().dataset.value).toBe(value)
}
async function writeName(field: 'Agent' | 'Tab', value: string) {
  await options()
  const input = document.querySelector<HTMLInputElement>(`[aria-label="${field} name"]`)!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
function launchResult(id: string) {
  const session = composerSession(id)
  const { continuity: _private, continuityOperations: _operations, ...created } = agentCreationFixture(session)
  return { created, projectionFailures: [], session,
    timeline: { agentSessionId: id, revision: 0, items: [] } }
}

describe('original Launcher input owner', () => {
  it.each([
    { failure: Object.assign(new Error('Creation refused'), { controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } }), outcome: 'refused' },
    { failure: new Error('Lost creation receipt'), outcome: 'unknown' }
  ])('retains the original names and Provider options when creation is $outcome', async ({ failure, outcome }) => {
    let reject!: (error: Error) => void
    const launch = vi.spyOn(api.sessions, 'launchAgent').mockImplementation(() => new Promise((_done, fail) => { reject = fail }))
    await dom.render(<RegionOwner />)
    await writeName('Agent', 'My reviewer')
    await writeName('Tab', 'Review tab')
    await selectMode('review')
    expect(useAppStore.getState().launcherNameDrafts[regionId]).toEqual({ agentName: 'My reviewer', tabName: 'Review tab' })
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close launch options"]')!.click())
    await dom.click('.launcher-launch-button')
    await act(async () => vi.waitFor(() => expect(launch).toHaveBeenCalledOnce()))
    expect(dom.container.querySelector('[data-pending-owner]')).not.toBeNull()
    const request = launch.mock.calls[0]![0]
    expect(request).toMatchObject({ agentSessionId: expect.any(String), createOperationId: expect.any(String), launchOptions: { mode: 'review' } })
    await act(async () => reject(failure))
    expect(launch).toHaveBeenCalledOnce()
    const state = useAppStore.getState()
    expect(state.agentComposerDrafts[regionId]).toBe('Keep the complete request')
    expect(state.launcherNameDrafts[regionId]).toEqual({ agentName: 'My reviewer', tabName: 'Review tab' })
    expect(state.launcherOptionDrafts[regionId]).toEqual({ codex: { mode: 'review' } })
    if (outcome === 'unknown') {
      expect(state.tabs[tabId]?.regions[regionId]).toMatchObject({ kind: 'agent', phase: 'launching', sessionId: request.agentSessionId })
      expect(state.pendingAgentLaunches[request.agentSessionId!]?.request?.createOperationId).toBe(request.createOperationId)
      expect(dom.container.querySelector('.launcher-launch-button')).toBeNull()
      return
    }
    expect(state.pendingAgentLaunches[request.agentSessionId!]).toBeUndefined()
    expect(dom.container.querySelector('.tiptap')?.textContent).toBe('Keep the complete request')
    await options()
    expect(modeButton().dataset.value).toBe('review')
    expect(document.querySelector<HTMLInputElement>('[aria-label="Agent name"]')!.value).toBe('My reviewer')
    expect(document.querySelector<HTMLInputElement>('[aria-label="Tab name"]')!.value).toBe('Review tab')
    await writeName('Agent', 'New reviewer')
    expect(useAppStore.getState().launcherNameDrafts[regionId]?.agentName).toBe('New reviewer')
  })

  it('keeps selections in their exact Region and Provider when changing the target and returning', async () => {
    const launch = vi.fn().mockResolvedValue(undefined)
    useAppStore.setState({ launchAgent: launch })
    await dom.render(<NewTabSurface tabGroupId="input-group" tabId={tabId} regionId={regionId} />)
    await selectMode('review')
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close launch options"]')!.click())
    await dom.click('[data-executor-id="alternate"]')
    await dom.click('.launcher-launch-button')
    expect(launch.mock.calls[0]?.[0]).toBe('alternate')
    expect(launch.mock.calls[0]?.[4]).toEqual({})
    await options()
    expect(modeButton().dataset.value).toBe('')
    await selectMode('inspect')
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close launch options"]')!.click())
    await dom.click('.launcher-launch-button')
    expect(launch.mock.calls[1]?.[4]).toEqual({ mode: 'inspect' })
    await dom.click('[data-executor-id="codex"]')
    await options()
    expect(modeButton().dataset.value).toBe('review')
    await dom.render(null)
    await dom.render(<NewTabSurface tabGroupId="input-group" tabId={tabId} regionId="other-input-region" />)
    await options()
    expect(modeButton().dataset.value).toBe('')
    expect(useAppStore.getState().launcherOptionDrafts[regionId]).toEqual({ codex: { mode: 'review' }, alternate: { mode: 'inspect' } })
  })

  it('rehydrates serialized names and choices through the existing durable Store and displays them', async () => {
    await dom.render(<RegionOwner />)
    await writeName('Agent', 'Durable reviewer')
    await writeName('Tab', 'Durable tab')
    await selectMode('review')
    const options = useAppStore.persist.getOptions()
    const serialized = JSON.stringify({ state: options.partialize!(useAppStore.getState()), version: options.version })
    await dom.render(null)
    useAppStore.persist.setOptions({ storage: { getItem: async () => JSON.parse(serialized), setItem() {}, removeItem() {} } })
    useAppStore.setState({ agentComposerDrafts: {}, launcherNameDrafts: {}, launcherOptionDrafts: {} })
    await act(async () => useAppStore.persist.rehydrate())
    expect(useAppStore.getState().launcherNameDrafts[regionId]).toEqual({ agentName: 'Durable reviewer', tabName: 'Durable tab' })
    expect(useAppStore.getState().launcherOptionDrafts[regionId]).toEqual({ codex: { mode: 'review' } })
    await dom.render(<RegionOwner />)
    await dom.click('[aria-label="Launch options"]')
    expect(document.querySelector<HTMLInputElement>('[aria-label="Agent name"]')!.value).toBe('Durable reviewer')
    expect(document.querySelector<HTMLInputElement>('[aria-label="Tab name"]')!.value).toBe('Durable tab')
    expect(modeButton().dataset.value).toBe('review')
    expect(dom.container.querySelector('.tiptap')?.textContent).toBe('Keep the complete request')
  })

  it('consumes exactly the submitted Provider choices and original semantic draft after a successful attachment', async () => {
    const state = useAppStore.getState()
    const draft = `Please use ${encodeSemanticReference({ token: '', label: 'Review', kind: 'skill', reference: _hygiene_fixturePath("repo/SKILL.md") })}`
    state.setAgentComposerDraft(regionId, draft)
    state.setLauncherNameDraft(regionId, 'agentName', '  My reviewer  ')
    state.setLauncherOptionDraft(regionId, 'codex', 'mode', 'review')
    state.setLauncherOptionDraft(regionId, 'alternate', 'mode', 'inspect')
    vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => launchResult(input.agentSessionId!))
    await state.launchAgent('codex', expandSemanticReferences(draft), 'input-group', { tabId, regionId },
      useAppStore.getState().launcherOptionDrafts[regionId]!.codex,
      { agentName: 'My reviewer' })
    const attached = useAppStore.getState()
    expect(attached.tabs[tabId]?.regions[regionId]).toMatchObject({ kind: 'agent', phase: 'attached' })
    expect(attached.agentComposerDrafts[regionId]).toBeUndefined()
    expect(attached.launcherNameDrafts[regionId]).toBeUndefined()
    expect(attached.launcherOptionDrafts[regionId]).toEqual({ alternate: { mode: 'inspect' } })
  })

  it('keeps newer original-owner edits when an earlier launch completes late', async () => {
    const state = useAppStore.getState()
    state.setLauncherNameDraft(regionId, 'agentName', 'Original reviewer')
    state.setLauncherOptionDraft(regionId, 'codex', 'mode', 'review')
    let resolve!: (result: ReturnType<typeof launchResult>) => void
    const launch = vi.spyOn(api.sessions, 'launchAgent').mockImplementation(() => new Promise(done => { resolve = done }))
    const pending = state.launchAgent('codex', 'Keep the complete request', 'input-group', { tabId, regionId },
      useAppStore.getState().launcherOptionDrafts[regionId]!.codex, { agentName: 'Original reviewer' })
    await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce())
    expect(launch.mock.calls[0]![0]).toMatchObject({ prompt: 'Keep the complete request', launchOptions: { mode: 'review' } })
    useAppStore.getState().setAgentComposerDraft(regionId, 'A newer request')
    useAppStore.getState().setLauncherNameDraft(regionId, 'agentName', 'Newer reviewer')
    useAppStore.getState().setLauncherOptionDraft(regionId, 'codex', 'mode', 'newer-choice')
    resolve(launchResult(launch.mock.calls[0]![0].agentSessionId!))
    await pending
    expect(useAppStore.getState().agentComposerDrafts[regionId]).toBe('A newer request')
    expect(useAppStore.getState().launcherNameDrafts[regionId]?.agentName).toBe('Newer reviewer')
    expect(useAppStore.getState().launcherOptionDrafts[regionId]?.codex).toEqual({ mode: 'newer-choice' })
  })

  it('does not consume a different unsent original draft for a contextual launch', async () => {
    const state = useAppStore.getState()
    state.setLauncherNameDraft(regionId, 'agentName', 'Unsent reviewer')
    state.setLauncherOptionDraft(regionId, 'codex', 'mode', 'review')
    vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => launchResult(input.agentSessionId!))
    await state.launchAgent('codex', 'A different context request', 'input-group', { tabId, regionId }, undefined, { agentName: 'Context reviewer' })
    expect(useAppStore.getState().agentComposerDrafts[regionId]).toBe('Keep the complete request')
    expect(useAppStore.getState().launcherNameDrafts[regionId]?.agentName).toBe('Unsent reviewer')
    expect(useAppStore.getState().launcherOptionDrafts[regionId]?.codex).toEqual({ mode: 'review' })
  })

  it('does no retained Launcher React commits for unrelated Agent or Launcher inputs, while its own inputs still update', async () => {
    const paints = vi.fn()
    const show = (visible: boolean) => dom.render(<div hidden={!visible} inert={!visible}>
      <Profiler id="retained-launcher" onRender={paints}>
        <NewTabSurface tabGroupId="input-group" tabId={tabId} regionId={regionId} visible={visible} />
      </Profiler>
    </div>)
    await show(false)
    paints.mockClear()
    for (const text of ['a', 'ab', 'abc']) await act(async () => {
      useAppStore.getState().setAgentComposerDraft('unrelated-agent', text)
      useAppStore.getState().setLauncherNameDraft('unrelated-launcher', 'agentName', text)
      useAppStore.getState().setLauncherOptionDraft('unrelated-launcher', 'codex', 'mode', text)
    })
    expect(paints).not.toHaveBeenCalled()
    await act(async () => useAppStore.getState().setAgentComposerDraft(regionId, 'Original owner remains writable'))
    expect(paints).toHaveBeenCalled()
    expect(dom.draft(regionId)).toBe('Original owner remains writable')
    expect(dom.container.querySelector('.composer__editor')?.textContent).toBe('Original owner remains writable')
    await show(true)
    expect(dom.container.querySelector('.tiptap')?.textContent).toBe('Original owner remains writable')
    await writeName('Agent', 'Retained reviewer')
    await selectMode('review')
    await show(false)
    expect(document.querySelector('.launch-refine__panel')).toBeNull()
    await act(async () => useAppStore.getState().setAgentComposerDraft(regionId, 'Changed while hidden'))
    await show(true)
    expect(dom.editorText()).toBe('Changed while hidden')
    await options()
    expect(document.querySelector<HTMLInputElement>('[aria-label="Agent name"]')!.value).toBe('Retained reviewer')
    expect(modeButton().dataset.value).toBe('review')
  })
})
