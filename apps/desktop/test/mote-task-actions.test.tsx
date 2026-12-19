// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_AGENT_CONTINUITY_POLICY } from '@agentmux/core/agent-session-recovery'
import type { MoteDialoguePage, MoteDialogueRead } from '@agentmux/core/mote-dialogue'
import { PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID, scratchTopicDirectoryName, scratchTopicLogicalPath } from '@agentmux/host/mote-model'
import type { ScratchTopicSnapshot } from '../src/shared/contracts'
import { AgentTaskAction, type AgentTaskActionItem, type AgentTaskRecipient } from '../src/renderer/src/components/AgentTaskAction'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { moteConnectionTarget } from '../src/renderer/src/lib/mote-connection-default'
import { moteEntryDraftKey } from '../src/renderer/src/lib/mote-entry-hold'
import { readPmoTeamsTopicFloatingState, requestPmoTeamsTopicFloatingClose } from '../src/renderer/src/lib/pmo-teams-topic-floating'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { createWorkspaceLayout } from '@agentmux/layout'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { initializeSpatialControlFixture } from './helpers/spatial-control-owner-fixture'
import { installNoteCanvasGeometry } from './helpers/note-canvas-dom'

const dom = composerDOM()
const sendQueuedAgentSteer = useAppStore.getState().sendQueuedAgentSteer
const scratch = { ...composerConfig.workspaces[0]!, id: SCRATCH_WORKSPACE_ID, name: 'Motes' }
const mote = (id: string, title: string): ScratchTopicSnapshot => ({ id, title, summary: '', collaborators: [], kind: 'mote',
  directoryPath: scratchTopicDirectoryName(id), topicPath: scratchTopicDirectoryName(id) + '/topic.md',
  soul: { path: scratchTopicDirectoryName(id) + '/SOUL.md', content: 'Original role', version: 'v1' } })
const leader = mote(PMO_TEAMS_TOPIC_ID, 'Original Mote'), other = mote('launcher:other-helper', 'Other helper')
const scope = { workspace: scratch, topic: leader, rootPath: scratchTopicLogicalPath(scratch, leader)! }
const reference = { hostId: 'local', sessionId: 'original-main', displayWorkspaceId: SCRATCH_WORKSPACE_ID, groupId: 'mote-group', tabId: 'mote-tab', regionId: 'main-region' }
function page(input: MoteDialogueRead, current = true): MoteDialoguePage {
  return { main: { target: input.target, identity: null, status: 'ready', resource: null, documentRevision: 'doc-v1', roleRevision: 'role-v1', current: current ? reference : null, issue: null },
    links: [], incarnation: null, throughSequence: 0, next: null, coverage: 'linked-sources-only', sourceStatus: 'read', sourceIssue: null }
}
const actions = (): readonly AgentTaskActionItem[] => ['Organize', 'Analyze', 'Learn'].map(id => ({ id, label: id,
  description: `${id} this original group`, createTask: vi.fn(async (recipient: AgentTaskRecipient) => `${id}: ${JSON.stringify(recipient)}. Ask the user before changing original work.`) }))
beforeEach(() => {
  installNoteCanvasGeometry()
  const main = composerSession('main-ui'); main.control.agentSessionId = reference.sessionId
  const sameIdOtherHost = composerSession('wrong-host'); sameIdOtherHost.control = { ...sameIdOtherHost.control, hostId: 'remote', agentSessionId: reference.sessionId }
  const tab = { ...createWorkbenchTab(reference.tabId, { regionId: reference.regionId, kind: 'agent', phase: 'attached', workspaceId: scratch.id, sessionId: main.id }), topicId: leader.id }
  useLauncherState.setState({ drafts: {}, moteTopicId: null, persistenceIssue: null })
  useAppStore.setState({ config: { ...structuredClone(composerConfig), workspaces: [...composerConfig.workspaces, scratch] }, sessions: [main, sameIdOtherHost],
    tabs: { [tab.id]: tab }, layouts: { [scratch.id]: createWorkspaceLayout(reference.groupId, [tab.id]) },
    scratchTopicSnapshots: { [scratch.id]: { scope: JSON.stringify([scratch.hostId, scratch.path]), revision: 0, reading: false, error: null, topics: [leader, other] } },
    spaceZoneBindings: {}, agentSteerQueues: {}, agentComposerDrafts: { 'main-ui': 'Keep Main draft', 'wrong-host': 'Keep remote draft' },
    refreshScratchTopics: vi.fn().mockResolvedValue(undefined), sendQueuedAgentSteer: vi.fn().mockResolvedValue(undefined) })
  vi.spyOn(api.moteDialogue, 'read').mockImplementation(async input => page(input))
  vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
  requestPmoTeamsTopicFloatingClose()
})
async function click(label: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(node =>
    (node.hasAttribute('data-mote-task-action-id') ? node.firstElementChild?.textContent?.trim() : node.textContent?.trim()) === label && !node.closest('[hidden], [inert]'))
  expect(button, `Visible original button ${label}`).toBeDefined()
  await act(async () => { button!.focus(); button!.click() })
}
async function choose(label: string) {
  const trigger = document.querySelector('[aria-label^="Choose recipient:"]')
  expect(trigger).not.toBeNull()
  await act(async () => trigger!.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })))
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent?.includes(label))
  expect(item, `Original recipient menu item ${label}`).toBeDefined()
  await act(async () => item!.click())
}
const queue = () => useAppStore.getState().agentSteerQueues['main-ui'] ?? []

it('three vertical actions share one directory consumer and queue distinct payloads to the exact Main with its role revision', async () => {
  const items = actions()
  await dom.render(<AgentTaskAction scopeKey="original-group" orientation="vertical" actions={items} />)
  expect(dom.container.querySelectorAll('.launcher-mote__target')).toHaveLength(1)
  expect(useAppStore.getState().refreshScratchTopics).toHaveBeenCalledOnce()
  for (const item of items) await click(item.label)
  expect(queue()).toHaveLength(3)
  expect(queue().map(item => item.text.split(':')[0])).toEqual(['Organize', 'Analyze', 'Learn'])
  for (const item of queue()) expect(item.moteMain).toEqual({ target: moteConnectionTarget(scope, {}), expectedRoleRevision: 'role-v1' })
  expect(useAppStore.getState().agentSteerQueues['wrong-host']).toBeUndefined()
  expect(useAppStore.getState().agentComposerDrafts).toEqual({ 'main-ui': 'Keep Main draft', 'wrong-host': 'Keep remote draft' })
  await click('Analyze')
  expect(queue()).toHaveLength(3)
})

it('an explicit New Agent target changes only the menu choice and delegates its prompt without Main reads or implicit launch', async () => {
  const onTask = vi.fn(), launch = vi.spyOn(useAppStore.getState(), 'launchAgent'), items = actions()
  await dom.render(<AgentTaskAction scopeKey="group" orientation="vertical" actions={items} newAgent={{ key: 'exact-project', onTask }} />)
  await choose('New Agent')
  expect(useLauncherState.getState().moteTopicId).toBeNull()
  expect(onTask).not.toHaveBeenCalled(); expect(api.moteDialogue.read).not.toHaveBeenCalled()
  await click('Analyze')
  expect(items[1]!.createTask).toHaveBeenCalledExactlyOnceWith({ kind: 'new-agent', targetKey: 'exact-project' })
  expect(onTask).toHaveBeenCalledOnce(); expect(onTask.mock.calls[0]![0].prompt).toContain('Analyze:')
  expect(onTask.mock.calls[0]![1]()).toBe(true)
  expect(launch).not.toHaveBeenCalled(); expect(queue()).toEqual([]); expect(api.moteDialogue.read).not.toHaveBeenCalled()
  expect(useLauncherState.getState().drafts).toEqual({})
})

it('changing the exact New Agent project retains its kind selection and supersedes the old prepared prompt', async () => {
  let finish!: (prompt: string) => void
  const items = [{ id: 'analyze', label: 'Analyze', createTask: vi.fn(() => new Promise<string>(resolve => { finish = resolve })) }]
  const onTask = vi.fn()
  const show = (key: string) => dom.render(<AgentTaskAction scopeKey="group" actions={items} orientation="vertical" newAgent={{ key, onTask, details: <span>Exact project {key}</span> }} />)
  await show('first'); await choose('New Agent'); await click('Analyze')
  await show('second')
  expect(document.querySelector('[aria-label="Choose recipient: New Agent"]')).not.toBeNull()
  expect(dom.container.textContent).toContain('Exact project second')
  await act(async () => finish('Earlier project prompt'))
  expect(onTask).not.toHaveBeenCalled(); expect(queue()).toEqual([])
})

it('the original chooser can return from New Agent to another real Mote without confusing its ID with a project key', async () => {
  const items = actions(), onTask = vi.fn()
  await dom.render(<AgentTaskAction scopeKey="group" actions={items} orientation="vertical" newAgent={{ key: other.id, onTask }} />)
  await choose('New Agent'); await choose(other.title)
  expect(useLauncherState.getState().moteTopicId).toBe(other.id)
  await click('Learn')
  expect(items[2]!.createTask).toHaveBeenCalledExactlyOnceWith({ kind: 'mote', topicId: other.id, hostId: reference.hostId })
  expect(onTask).not.toHaveBeenCalled()
  expect(api.moteDialogue.read).toHaveBeenCalledExactlyOnceWith({ target: moteConnectionTarget({ workspace: scratch, topic: other, rootPath: scratchTopicLogicalPath(scratch, other)! }, {}), kind: 'main' })
  expect(queue()).toHaveLength(1)
})

it('a detached portal stops a pending Main admission and returning to the same scope does not revive it', async () => {
  let finish!: (value: MoteDialoguePage) => void
  vi.mocked(api.moteDialogue.read).mockImplementationOnce(input => new Promise(resolve => { finish = value => resolve(value); void input }))
  const items = actions(), host = document.createElement('div'); document.body.append(host)
  const show = (visible: boolean) => dom.render(<AgentTaskAction scopeKey="group" actions={items} orientation="vertical" active={visible} portalContainer={visible ? host : null} />)
  try {
    await show(true); await click('Organize'); await show(false); await show(true)
    await act(async () => finish(page(vi.mocked(api.moteDialogue.read).mock.calls[0]![0])))
    expect(queue()).toEqual([]); expect(readPmoTeamsTopicFloatingState()?.open).toBe(false)
  } finally { await dom.render(null); host.remove() }
})

it('a detached portal stops a pending New Agent callback and shares one in-flight guard across actions', async () => {
  let finish!: (value: string) => void
  const items = actions(), onTask = vi.fn(), host = document.createElement('div'); document.body.append(host)
  items[0]!.createTask = vi.fn(() => new Promise<string>(resolve => { finish = resolve }))
  const show = (visible: boolean) => dom.render(<AgentTaskAction scopeKey="group" actions={items} orientation="vertical" active={visible} portalContainer={visible ? host : null} newAgent={{ key: 'project', onTask }} />)
  try {
    await show(true)
    await act(async () => host.querySelector('[aria-label^="Choose recipient:"]')!.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })))
    const target = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.includes('New Agent'))!
    expect(target).toBeDefined(); expect(host.contains(target)).toBe(true)
    await act(async () => target.click()); await click('Organize')
    expect(host.querySelector('[data-mote-task-action]')?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Preparing task…')
    await click('Analyze'); await show(false)
    await act(async () => finish('Original prepared prompt'))
    expect(onTask).not.toHaveBeenCalled(); expect(items[1]!.createTask).not.toHaveBeenCalled()
  } finally { await dom.render(null); host.remove() }
})

it('queued and unknown receipts survive a portal closing, including a later queue rejection, without replay', async () => {
  let reject!: (cause: unknown) => void
  const send = vi.spyOn(useAppStore.getState(), 'send').mockImplementation((_id, _prompt, rejected) => { reject = rejected!; return true })
  const items = actions(), host = document.createElement('div'); document.body.append(host)
  const show = (visible: boolean) => dom.render(<AgentTaskAction scopeKey="group" actions={items} orientation="vertical" active={visible} portalContainer={visible ? host : null} />)
  try {
    await show(true); await click('Organize'); await show(false)
    await act(async () => reject(new Error('Original input unconfirmed')))
    await show(true)
    expect(host.textContent).toContain('Delivery needs checking')
    expect(host.textContent).toContain('Original input unconfirmed')
    await click('Organize'); expect(send).toHaveBeenCalledOnce(); expect(items[0]!.createTask).toHaveBeenCalledOnce()
  } finally { await dom.render(null); host.remove() }
})

it('a fresh Focus handoff to an ended Main uses the original thread with its selection intact', async () => {
  const focusTask = { scope: { kind: 'selection' as const },
    selection: { kind: 'members' as const, references: [{ hostId: 'local', contextId: 'original-member' }] } }
  const items = [{ id: 'organize', label: 'Organize', createTask: async () => ({ prompt: 'Review this task.', focusTask }) }]
  useAppStore.setState(state => ({ sendQueuedAgentSteer, sessions: state.sessions.map(session =>
    session.id === 'main-ui' && session.kind === 'agent' ? { ...session, processState: 'exited' as const } : session) }))
  await initializeSpatialControlFixture([leader, other])
  const thread = vi.spyOn(api.moteDialogue, 'submitInput').mockResolvedValue({ input: null, route: null, record: null })
  const recover = vi.spyOn(api.sessions, 'recover')
  await dom.render(<AgentTaskAction scopeKey="original-group" actions={items} orientation="vertical" />)
  await click('Organize')
  await vi.waitFor(() => expect(thread).toHaveBeenCalledExactlyOnceWith({ target: moteConnectionTarget(scope, {}),
    thread: { operationId: queue()[0]!.operationId, prompt: 'Review this task.', focusTask } }))
  await click('Organize')
  expect(thread).toHaveBeenCalledOnce()
  expect(recover).not.toHaveBeenCalled()
})

it('a missing native resume target reports the exact retained Focus task and opens its original conversation', async () => {
  const reason = 'This Agent Session has no verified Provider handle for native resume.'
  const focusTask = { scope: { kind: 'project' as const, hostId: 'local', projectSpaceId: 'original-project' },
    selection: { kind: 'members' as const, references: [{ hostId: 'local', contextId: 'original-member' }] } }
  const items = [{ id: 'organize', label: 'Organize', createTask: async () => ({ prompt: 'Organize the original group.', focusTask }) }]
  // A fresh Main question now belongs to the thread. Only a previously bound
  // recovery intent still goes through the original Session recovery owner.
  useAppStore.setState(state => ({ sessions: state.sessions.map(session =>
    session.id === 'main-ui' && session.kind === 'agent' ? { ...session, processState: 'exited' as const } : session) }))
  await initializeSpatialControlFixture([leader, other])
  const control = useAppStore.getState().sessions.find(session => session.id === 'main-ui')!.control
  if (control.kind !== 'agent') throw new Error('Expected the original Main')
  useAppStore.setState({ sendQueuedAgentSteer(sessionId, operationId) {
    useAppStore.setState(state => ({ agentSteerQueues: { ...state.agentSteerQueues, [sessionId]: queue().map(entry => ({
      ...entry, resumeInputIntent: { control, input: { submissionId: operationId, prompt: entry.text, authorHuman: true,
        sourceChannel: 'message-tool' as const, ...(entry.agentMuxNote ? { agentMuxNote: entry.agentMuxNote } : {}) } }
    })) } }))
    return sendQueuedAgentSteer(sessionId, operationId)
  } })
  const recover = vi.spyOn(api.sessions, 'recover').mockImplementation(async (control, _path, operationId, request) => {
    if (!operationId) throw new Error('Expected original task operation')
    expect(control).toMatchObject({ kind: 'agent', hostId: reference.hostId, agentSessionId: reference.sessionId })
    expect(request?.focusTask).toEqual(focusTask)
    const input = request!.input!, evidence = { kind: 'run-ended' as const, state: 'exited' as const, observedAt: 2 }
    const unavailable = { kind: 'unavailable' as const, reason: 'native-handle-unavailable' as const, agentSessionId: reference.sessionId, previousRun: control.run, evidence }
    return { ...unavailable, continuity: { ...unavailable, operationId, trigger: 'input', policy: DEFAULT_AGENT_CONTINUITY_POLICY, admittedAt: 1, observedAt: 2, rechecks: 0,
      launchInput: { input, prompt: input.prompt, digest: 'original-content', message: { userContent: input.prompt, authorHuman: true, sourceChannel: 'message-tool' },
        delivery: 'launch', lifecycleOperationId: operationId, state: 'prepared' } },
      inputFailure: { name: 'AgentMuxError', code: 'AGENT_NATIVE_IDENTITY_UNCONFIRMED', message: reason } } as const
  })
  await dom.render(<AgentTaskAction scopeKey="original-group" actions={items} orientation="vertical" />)
  await click('Organize')
  await act(async () => { await vi.waitFor(() => expect(queue()[0]?.errorCode).toBe('AGENT_NATIVE_IDENTITY_UNCONFIRMED')) })
  expect(dom.container.textContent).toContain('Task kept in the original conversation. It was not sent.')
  expect(dom.container.textContent).toContain(reason)
  expect(queue()).toMatchObject([{ operationId: recover.mock.calls[0]![2], text: 'Organize the original group.', focusTask,
    awaitingExplicitSend: true, errorCode: 'AGENT_NATIVE_IDENTITY_UNCONFIRMED' }])
  await click('Open original conversation')
  expect(readPmoTeamsTopicFloatingState()).toMatchObject({ agentTarget: { hostId: 'local', agentSessionId: reference.sessionId } })
  await click('Organize')
  expect(recover).toHaveBeenCalledOnce()
  expect(queue()).toHaveLength(1)
  await dom.render(null)
  await dom.render(<AgentTaskAction scopeKey="original-group" actions={items} orientation="vertical" />)
  await click('Organize')
  expect(dom.container.textContent).toContain(reason)
  expect(recover).toHaveBeenCalledOnce()
  expect(queue()).toHaveLength(1)
})

it('a missing Main keeps the exact Mote draft and does not replay it when the Main later appears', async () => {
  vi.mocked(api.moteDialogue.read).mockImplementation(async input => page(input, false))
  const items = actions(), launch = vi.spyOn(useAppStore.getState(), 'launchAgent')
  await dom.render(<AgentTaskAction scopeKey="group" actions={items} orientation="vertical" />)
  await click('Learn')
  expect(useLauncherState.getState().drafts[moteEntryDraftKey(scope)]?.prompt).toContain('Learn:')
  vi.mocked(api.moteDialogue.read).mockImplementation(async input => page(input))
  await click('Learn')
  expect(api.moteDialogue.read).toHaveBeenCalledOnce(); expect(queue()).toEqual([]); expect(launch).not.toHaveBeenCalled()
})

it('prepared New Agent tasks reopen the original caller receipt and do not prepare a second Launcher', async () => {
  const items = actions(), onOpen = vi.fn()
  const onTask = vi.fn(({ prompt }: { prompt: string }) => ({ kind: 'prepared' as const, open: () => onOpen(prompt) }))
  await dom.render(<AgentTaskAction scopeKey="group" actions={items} orientation="vertical" newAgent={{ key: 'project', onTask }} />)
  await choose('New Agent'); await click('Organize'); await click('Analyze'); await click('Organize')
  expect(onTask).toHaveBeenCalledTimes(2); expect(onOpen).toHaveBeenCalledExactlyOnceWith(onTask.mock.calls[0]![0].prompt)
  expect(onOpen.mock.calls[0]![0]).not.toBe(onTask.mock.calls[1]![0].prompt)
  expect(dom.container.textContent).toContain('Task prepared in the original Launcher')
})

it('an unknown New Agent preparation keeps its prompt without inventing an open receipt or repeating preparation', async () => {
  const items = actions(), onTask = vi.fn(() => { throw new Error('Original Launcher preparation unconfirmed') })
  await dom.render(<AgentTaskAction scopeKey="group" actions={items} orientation="vertical" newAgent={{ key: 'project', onTask }} />)
  await choose('New Agent'); await click('Learn'); await click('Learn')
  expect(onTask).toHaveBeenCalledOnce()
  expect(dom.container.querySelector<HTMLButtonElement>('[data-mote-task-action-id="Learn"]')!.disabled).toBe(true)
  expect(dom.container.textContent).toContain('Original Launcher preparation unconfirmed')
  expect(dom.container.textContent).toContain('Learn:')
  expect(api.moteDialogue.read).not.toHaveBeenCalled(); expect(queue()).toEqual([])
})

it('checks the custom action Executor against the selected Mote Main before queuing', async () => {
  const action = { ...actions()[0]!, allowedExecutorIds: ['unrelated-executor'] }
  await dom.render(<AgentTaskAction scopeKey="restricted-task" orientation="vertical" actions={[action]} />)
  await click(action.label)
  expect(queue()).toHaveLength(0)
  expect(dom.container.textContent).toContain('Choose another recipient')
  expect(useAppStore.getState().agentComposerDrafts['main-ui']).toBe('Keep Main draft')
})

it('declared existing-only tasks omit Mote and New Agent without reading either destination', async () => {
  const task = actions()[0]!, onTask = vi.fn()
  await dom.render(<AgentTaskAction scopeKey="exact" orientation="vertical" sourceCount={2}
    actions={[{ ...task, routes: [{ target: 'existing-agent', trigger: 'send-task' }] }]}
    existingAgentSources={[{ hostId: 'local', agentSessionId: 'other' }]} newAgent={{ key: 'exact', onTask }} />)
  expect(dom.container.querySelector('.existing-agent-field')).not.toBeNull()
  expect(dom.container.querySelector<HTMLButtonElement>('[data-mote-task-action-id="Organize"]')?.disabled).toBe(true)
  const trigger = dom.container.querySelector('[aria-label="Choose recipient: 已有 Agent"]')
  expect(trigger).not.toBeNull()
  await act(async () => trigger!.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })))
  expect([...document.querySelectorAll('[role="menuitem"]')].map(item => item.textContent?.trim())).toEqual(['已有 Agent'])
  expect(useAppStore.getState().refreshScratchTopics).not.toHaveBeenCalled()
  expect(api.moteDialogue.read).not.toHaveBeenCalled()
  expect(onTask).not.toHaveBeenCalled()
  expect(task.createTask).not.toHaveBeenCalled()
})

it('declared task recipients determine which actions appear without preparing a task on selection', async () => {
  const items = actions(), onTask = vi.fn()
  await dom.render(<AgentTaskAction scopeKey="mixed" orientation="vertical" sourceCount={2}
    actions={[{ ...items[0]!, routes: [{ target: 'mote', trigger: 'send-task' }] },
      { ...items[1]!, routes: [{ target: 'new-agent', trigger: 'confirm-launcher' }] }]}
    newAgent={{ key: 'exact', onTask }} />)
  const visible = () => [...dom.container.querySelectorAll<HTMLElement>('[data-mote-task-action-id]')].map(node => node.dataset.moteTaskActionId)
  expect(visible()).toEqual(['Organize'])
  await choose('New Agent')
  expect(visible()).toEqual(['Analyze'])
  expect(onTask).not.toHaveBeenCalled()
  for (const item of items) expect(item.createTask).not.toHaveBeenCalled()
  await click('Analyze')
  expect(onTask).toHaveBeenCalledOnce()
  expect(queue()).toHaveLength(0)
})

it('omits the chooser when no recipient can perform the declared operation', async () => {
  await dom.render(<AgentTaskAction scopeKey="no-target" orientation="vertical" sourceCount={1}
    actions={[{ ...actions()[0]!, routes: [{ target: 'existing-agent', trigger: 'confirm-handoff' }] }]}
    existingAgentSources={[{ hostId: 'local', agentSessionId: 'other' }]} />)
  expect(dom.container.querySelector('.mote-task-action__recipient')).toBeNull()
  expect(dom.container.querySelector('[data-mote-task-action-id]')).toBeNull()
  expect(dom.container.textContent).toContain('No supported recipient')
  expect(useAppStore.getState().refreshScratchTopics).not.toHaveBeenCalled()
})

it.each(['local', 'remote', 'alias'])('checks the original Host and Session behind the Mote Main against a %s source', async hostId => {
  if (hostId === 'alias') {
    const transport = { state: 'connected', transport: 'ssh', fallback: false, establishedAt: 1, observedAt: 2, runtimeId: 'shared-runtime' } as const
    useAppStore.setState({ hostTransports: { local: transport, alias: transport } })
  }
  const [action] = actions()
  await dom.render(<AgentTaskAction scopeKey="exact-mote" orientation="vertical" sourceCount={1}
    actions={[{ ...action!, routes: [{ target: 'mote', trigger: 'send-task' }] }]}
    existingAgentSources={[{ hostId, agentSessionId: reference.sessionId }]} />)
  await click('Organize')
  expect(action!.createTask).toHaveBeenCalledWith({ kind: 'mote', topicId: leader.id, hostId: reference.hostId })
  if (hostId === reference.hostId || hostId === 'alias') {
    expect(queue()).toHaveLength(0)
    expect(dom.container.textContent).toContain('Main is a source Agent')
    expect(useLauncherState.getState().drafts).toEqual({})
  } else expect(queue()).toHaveLength(1)
})
