import { moteConfig, moteTopic, moteTopics, scratchWorkspace } from './fixtures/mote-workface'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { PmoTeamsTopicEntry } from '../src/renderer/src/components/PmoTeamsTopicEntry'
import { readPmoTeamsTopicFloatingState, requestPmoTeamsTopicFloatingClose } from '../src/renderer/src/lib/pmo-teams-topic-floating'
// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { SpaceCreateMenu } from '../src/renderer/src/components/SpaceCreateMenu'
import { SpaceTopicsTree } from '../src/renderer/src/components/SpaceTopicsTree'
import { SurfaceSwitch } from '../src/renderer/src/components/TopRowChrome'
import type { SessionSnapshot } from '../src/shared/contracts'
import { GlobalBoardSurface } from '../src/renderer/src/components/GlobalBoardSurface'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { DEFAULT_MOTE_SOUL, DEFAULT_PMO_TEAMS_TOPIC_WIKI, MOTE_COORDINATION_ROLE, SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'

vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
afterAll(() => { vi.unstubAllGlobals() })

const initial = useAppStore.getState()
const roots: ReturnType<typeof createRoot>[] = []
afterEach(async () => {
  await act(async () => { for (const root of roots.splice(0)) root.unmount() })
  requestPmoTeamsTopicFloatingClose({ restoreFocus: false })
  vi.restoreAllMocks()
  useAppStore.setState(initial, true)
  localStorage.clear()
  document.body.replaceChildren()
})
function mount() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  return { root, container }
}

it('shows Mote consistently in the real Space tree, creation menu and fixed navigation', async () => {
  const { root, container } = mount()
  const workspace = scratchWorkspace
  const primary = moteTopics[0]!
  const create = vi.fn<typeof initial.createScratchTopic>().mockResolvedValue(moteTopic('launcher:new-mote', 'New Mote', true))
  const openTopic = vi.fn<typeof initial.openScratchTopic>().mockResolvedValue(true)
  const ensure = vi.spyOn(api.scratch, 'ensureMote').mockResolvedValue(primary)
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([primary])
  useAppStore.setState({
    config: { ...moteConfig, workspaces: [workspace] }, sessions: [], tabs: {}, layouts: {},
    scratchTopicSnapshots: { [SCRATCH_WORKSPACE_ID]: {
      scope: scratchTopicsScope(workspace), revision: 1, topics: [primary], error: null, reading: false
    } },
    mainSurface: 'board', createScratchTopic: create, openScratchTopic: openTopic
  })
  const focus = useAppStore.getState().agentFocus
  await act(async () => root.render(createElement('div', {},
    createElement(SurfaceSwitch),
    createElement(SpaceTopicsTree, { workspace, icons: {}, onChangeIcon: () => {} }),
    createElement(SpaceCreateMenu, { onOpenFolder: async () => {} })
  )))
  const launcher = document.querySelector<HTMLButtonElement>('.surface-navigation__slot--launcher .pmo-teams-topic-compact-launcher__button')!
  const moteRow = container.querySelector<HTMLButtonElement>('.space-mote-row')!
  expect(launcher.getAttribute('aria-label')).toBe('Open Mote')
  expect(launcher.getAttribute('aria-expanded')).toBe('false')
  expect(launcher.dataset.moteTargetTopic).toBe('launcher:leader')
  expect(document.getElementById(launcher.getAttribute('aria-describedby')!)?.textContent).toContain('Mote')
  expect(moteRow.textContent).toBe('Mote')
  expect(moteRow.getAttribute('aria-label')).toBe('Open Mote')
  await act(async () => { launcher.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })) })
  expect(launcher.dataset.motePresentation).toBe('preview')
  expect(launcher.getAttribute('aria-expanded')).toBe('true')
  await act(async () => launcher.click())
  expect(launcher.getAttribute('aria-label')).toBe('Close Mote')
  expect(launcher.dataset.motePresentation).toBe('pinned')
  expect(useAppStore.getState().mainSurface).toBe('board')
  expect(useAppStore.getState().agentFocus).toEqual(focus)
  await act(async () => { moteRow.click(); await Promise.resolve() })
  expect(ensure).not.toHaveBeenCalled()
  expect(openTopic).toHaveBeenCalledExactlyOnceWith('launcher:leader', SCRATCH_WORKSPACE_ID,
    expect.objectContaining({ signal: expect.any(AbortSignal), onRevealed: expect.any(Function) }))
  await act(async () => {
    container.querySelector('button[aria-label="Add Space"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  const menuItems = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  expect(menuItems.map(item => item.textContent)).toEqual(['Open Folder As a Project', 'New Agent in Inbox', 'New Topic in Inbox', 'Create Mote'])
  await act(async () => { menuItems[3]!.click(); await Promise.resolve() })
  expect(create).toHaveBeenCalledExactlyOnceWith('mote')
  expect(DEFAULT_MOTE_SOUL).toContain('this Mote')
  expect(MOTE_COORDINATION_ROLE).toContain('For Project/Goal coordination use amux mote playbook pmo')
  expect(DEFAULT_PMO_TEAMS_TOPIC_WIKI).toContain('# Mote Guide')
})

it('passes Mote product identity and PMO role through the real New Goal action', async () => {
  const { root, container } = mount()
  let save!: (id: string) => void
  const createDemand = vi.fn<typeof initial.createDemand>(() => new Promise<string>(resolve => { save = resolve }))
  const requestDemandPmoTask = vi.fn<typeof initial.requestDemandPmoTask>().mockResolvedValue('launcher:goal-context')
  useAppStore.setState({ config: { ...moteConfig, workspaces: [] }, sessions: [], demands: {}, selectedDemandId: null, createDemand, requestDemandPmoTask })
  await act(async () => root.render(createElement(GlobalBoardSurface)))
  const newGoal = container.querySelector<HTMLButtonElement>('button[aria-label="New Goal"]')!
  expect(document.getElementById(newGoal.getAttribute('aria-describedby')!)?.textContent).toBe('Draft + discussion')
  expect(createDemand).not.toHaveBeenCalled()
  await act(async () => { newGoal.click() })
  expect(createDemand).toHaveBeenCalledExactlyOnceWith({
    title: 'Untitled goal', description: '', status: 'backlog', projectId: null, projectName: null, source: 'default-topic'
  }, expect.any(String))
  const creationOperationId = createDemand.mock.calls[0]![1]
  expect(creationOperationId).toBeTruthy()
  expect(newGoal.disabled).toBe(true)
  expect(requestDemandPmoTask).not.toHaveBeenCalled()
  await act(async () => { save('demand:mote-name') })
  expect(requestDemandPmoTask).toHaveBeenCalledExactlyOnceWith('demand:mote-name', 'grill', { creationOperationId })
  expect(readPmoTeamsTopicFloatingState()).toMatchObject({ open: true, targetTabId: 'launcher:goal-context' })
})

it('names the existing coordination attention shortcut Mote while retaining its Session', async () => {
  const { root, container } = mount()
  const focusPmoSession = vi.fn()
  const session = {
    id: 'existing-mote-session', kind: 'agent', providerId: 'codex', executorId: 'codex', hostId: 'local',
    workspacePath: moteTopics[0]!.directoryPath, label: 'Existing collaborator',
    createdAt: 1, updatedAt: 1, processState: 'running', latestOutputBytes: 0,
    status: { state: 'waiting', source: 'native-hook', observedAt: 1 },
    capabilities: {}, control: { kind: 'agent', hostId: 'local', agentSessionId: 'existing-mote-session', run: { runId: 'existing-mote-run' } }
  } as SessionSnapshot
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue(moteTopics)
  useAppStore.setState({ scratchTopicSnapshots: { [SCRATCH_WORKSPACE_ID]: {
    scope: scratchTopicsScope(scratchWorkspace), revision: 1, topics: moteTopics, error: null, reading: false
  } }, config: { ...moteConfig, workspaces: [scratchWorkspace] }, sessions: [session], tabs: {}, agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } }, focusPmoSession })
  await act(async () => root.render(createElement(PmoTeamsTopicEntry)))
  const attention = container.querySelector<HTMLButtonElement>('[data-mote-attention]')
  expect(attention).not.toBeNull()
  expect(attention!.getAttribute('aria-label')).toContain('Mote · 1 to review')
  expect(attention!.querySelector('[data-semantic-icon="action.open-external"]')).toBeNull()
  await act(async () => attention!.click())
  expect(focusPmoSession).not.toHaveBeenCalled()
  expect(useAppStore.getState().sessions).toEqual([session])
})
