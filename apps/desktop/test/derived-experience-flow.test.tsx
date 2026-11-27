// @vitest-environment happy-dom
import { webcrypto } from 'node:crypto'
import { act, useMemo, useRef, useState } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { learningPublicFixture } from '../../host/test/agent-learning-public-fixture'
import { FocusContextRow } from '../src/renderer/src/components/FocusContextRow'
import { SessionPane } from '../src/renderer/src/components/SessionPane'
import { SessionLearningSurface } from '../src/renderer/src/components/SessionLearningSurface'
import { api } from '../src/renderer/src/lib/api'
import { createFocusProjectionSelector } from '../src/renderer/src/lib/focus-context'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { useAppStore } from '../src/renderer/src/store'
import { createClientUiRoot } from './helpers/client-ui-render'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'

vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => <div /> }))

const initial = useAppStore.getState()
let host: HTMLDivElement, root: Root
let pending: Set<Promise<unknown>>
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  host = document.createElement('div')
  document.body.append(host)
  root = createClientUiRoot(host)
  pending = new Set()
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useAppStore.setState(initial, true)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function waitFor(assertion: () => void) {
  await vi.waitFor(async () => { await act(async () => { while (pending.size) await Promise.all([...pending]) }); assertion() })
}

function track<T>(promise: Promise<T>) {
  pending.add(promise)
  void promise.then(() => pending.delete(promise), () => pending.delete(promise))
  return promise
}

function press(node: HTMLElement, key: string, extra: KeyboardEventInit = {}, nativeKeyCode?: number) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra })
  if (nativeKeyCode !== undefined) Object.defineProperty(event, 'keyCode', { value: nativeKeyCode })
  return node.dispatchEvent(event)
}

async function learningScenario() {
  const f = await learningPublicFixture()
  vi.spyOn(api.agentLearning, 'call').mockImplementation((method, input) => track(f.client.call(method, input)))
  vi.spyOn(api.agentLearning, 'confirm').mockImplementation(input => track(f.authority.confirm(input)))
  vi.spyOn(api.topics, 'call').mockImplementation((method, input) => track(f.client.call(method, input)))
  vi.spyOn(api.spatial, 'read').mockImplementation(() => track(f.spatial.read()))
  useAppStore.setState({ config: { ...composerConfig, ...f.config }, executorDetections: {}, hostExecutorInventories: {},
    executeControl: async () => ({ operation: 'space.ls', ...(await track(f.client.call('space.ls', { target: {} }))) }) })
  const operation = await f.propose(await f.prepare())
  return { ...f, operation }
}

const stage = () => host.querySelector<HTMLElement>('[data-derived-action="pass-on-experience"]')
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!

async function choose(label: string, choice: string) {
  const trigger = button(label)
  await waitFor(() => expect(trigger.disabled).toBe(false))
  await act(async () => { trigger.focus(); press(trigger, 'ArrowDown') })
  const matches = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].filter(row => row.textContent?.includes(choice))
  await waitFor(() => expect(matches(), `One readable ${label} option for ${choice}`).toHaveLength(1))
  await act(async () => { const option = matches()[0]!; option.focus(); press(option, 'Enter') })
  await waitFor(() => expect(matches()).toHaveLength(0))
}

it('distinguishes same-name Topics through explicit review and records the actual chosen Topic', async () => {
  const f = await learningScenario()
  const first = f.targets[1]!
  const before = await f.client.call('topic.inspect', { topicId: first.topicId })
  const other = (await f.client.call('topic.create', { topicId: 'view:same-name-second-topic', title: before.topic!.title })).topic
  expect(other.title).toBe(before.topic!.title)
  expect(other.categorySpaceIds).toEqual(before.topic!.categorySpaceIds)
  expect(other.directoryPath).not.toBe(before.topic!.directoryPath)
  await act(async () => root.render(<SessionLearningSurface active source={{ hostId: 'local', agentSessionId: 'source' }} label="Original work" onClose={() => {}} />))
  await waitFor(() => expect(stage()?.querySelector('textarea')?.value).toBe(f.operation.candidate!.content))
  await choose('Learning destination', before.topic!.directoryPath)
  const confirm = button('Confirm & send for learning')
  const description = () => document.getElementById(confirm.getAttribute('aria-describedby') ?? '')?.textContent
  expect(description()).toContain(before.topic!.directoryPath)
  await choose('Learning destination', other.directoryPath)
  expect(description()).toContain(other.directoryPath)
  expect(description()).not.toContain(before.topic!.directoryPath)
  await choose('Learning Executor', 'Original saved Executor')
  expect(f.started).toHaveLength(1)
  await act(async () => confirm.click())
  await waitFor(() => expect(stage()?.querySelector('.session-learning__status')?.textContent).toContain(other.directoryPath))
  const { operation } = await f.client.call('agent.learning.inspect', { hostId: 'local', operationId: f.operation.operationId })
  expect(operation?.approved?.target).toMatchObject({ topicId: other.topicId, zoneId: other.zoneId })
  expect(operation?.learner?.context).toBe('confirmed')
  expect(f.started).toHaveLength(2)
})

it('keeps IME Escape in the candidate and returns a Focus handoff to the exact Region menu', async () => {
  const f = await learningScenario()
  const session = composerSession('source')
  const origin = { workspaceId: 'workspace', tabGroupId: 'source-group', tabId: 'source-tab', regionId: 'source-region' }
  const tab = createWorkbenchTab(origin.tabId, { kind: 'agent', phase: 'attached', regionId: origin.regionId, workspaceId: origin.workspaceId, sessionId: session.id })
  useAppStore.setState({ config: { ...composerConfig, ...f.config, workspaces: [...composerConfig.workspaces, ...f.config.workspaces] },
    sessions: [session], tabs: { [tab.id]: tab }, layouts: { [origin.workspaceId]: createWorkspaceLayout(origin.tabGroupId, [tab.id]) },
    spaceZoneBindings: {}, scratchTopicSnapshots: {}, mainSurface: 'agents', activeWorkspaceId: origin.workspaceId, timelines: {},
    viewModes: { [session.id]: 'terminal' }, agentComposerDrafts: { [session.id]: 'Original unsent draft' },
    agentFocus: { execution: { sessionId: session.id, history: [] }, pmo: { sessionId: null } } })
  function Focus() {
    const select = useMemo(createFocusProjectionSelector, [])
    const { contexts } = useAppStore(select)
    return <>{contexts.map(context => <FocusContextRow key={context.id} context={context} selected onSelect={() => {}} />)}</>
  }
  await act(async () => root.render(<><Focus /><SessionPane sessionId={session.id} surfaceKind="agent" visible parked interactiveResize={false} linkOrigin={origin} />
    <input aria-label="Later work in another Region" /></>))
  const trigger = host.querySelector<HTMLButtonElement>(`.agent-region-header[data-owner-region-id="${origin.regionId}"] .agent-region-header__more`)!
  const openFocusExperience = async () => {
    const card = host.querySelector<HTMLButtonElement>(`.focus-context[data-session-id="${session.id}"]`)!
    expect(card).toBeTruthy()
    await act(async () => { card.focus(); press(card, 'F10', { shiftKey: true }) })
    const item = () => [...document.querySelectorAll<HTMLElement>('.focus-context-menu [role="menuitem"]')].find(row => row.textContent === 'Pass on experience')
    await waitFor(() => expect(item()).toBeTruthy())
    await act(async () => item()!.click())
    await waitFor(() => expect(stage()?.querySelector('textarea')?.value).toBe(f.operation.candidate!.content))
    expect(useAppStore.getState().regionDerivedActionRequest).toBeNull()
  }
  await openFocusExperience()
  const editor = stage()!.querySelector('textarea')!
  await act(async () => editor.focus())
  for (const [flags, keyCode] of [[{ isComposing: true }, undefined], [{}, 229]] as const) {
    await act(async () => expect(press(editor, 'Escape', flags, keyCode)).toBe(true))
    expect(stage()).not.toBeNull()
    expect(document.activeElement).toBe(editor)
    expect(editor.value).toBe(f.operation.candidate!.content)
  }
  await act(async () => expect(press(editor, 'Escape')).toBe(false))
  expect(stage()).toBeNull()
  expect(document.activeElement).toBe(trigger)

  await act(async () => { trigger.focus(); press(trigger, 'ArrowDown') })
  const regionAction = () => [...document.querySelectorAll<HTMLElement>('.agent-region-menu [role="menuitem"]')].find(row => row.textContent === 'Pass on experience')
  await waitFor(() => expect(regionAction()).toBeTruthy())
  await act(async () => regionAction()!.click())
  await waitFor(() => expect(stage()?.querySelector('textarea')?.value).toBe(f.operation.candidate!.content))
  const later = host.querySelector<HTMLInputElement>('input[aria-label="Later work in another Region"]')!
  await act(async () => later.focus())
  expect(document.activeElement).toBe(later)
  await act(async () => button('Close experience review').click())
  expect(stage()).toBeNull()
  expect(document.activeElement).toBe(later)
  expect(useAppStore.getState().agentComposerDrafts[session.id]).toBe('Original unsent draft')
  expect(f.started).toHaveLength(1)
})

it('keeps a later adjacent focus when the original experience entry is still eligible', async () => {
  vi.spyOn(api.agentLearning, 'call').mockRejectedValue(new Error('Original learning observation unavailable'))
  function Workface() {
    const [open, setOpen] = useState(false)
    const original = useRef<HTMLButtonElement>(null)
    return <>
      <button ref={original} type="button" aria-label="Original experience entry" onClick={() => setOpen(true)}>Pass on experience</button>
      <div>{open ? <SessionLearningSurface source={{ hostId: 'local', agentSessionId: 'source' }} label="Original work" active
        returnTrigger={original.current} onClose={() => setOpen(false)} /> : null}</div>
      <input aria-label="Later document input" />
    </>
  }
  await act(async () => root.render(<Workface />))
  const original = button('Original experience entry')
  await act(async () => { original.focus(); original.click() })
  expect(document.activeElement).toBe(button('Close experience review'))
  const later = host.querySelector<HTMLInputElement>('input')!
  await act(async () => later.focus())
  expect(original.closest('[hidden], [inert], [aria-hidden="true"]')).toBeNull()
  const attemptedReturn = vi.spyOn(original, 'focus')
  await act(async () => button('Close experience review').click())
  expect(stage()).toBeNull()
  expect(attemptedReturn).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(later)
})
