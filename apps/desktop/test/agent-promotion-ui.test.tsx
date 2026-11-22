// @vitest-environment happy-dom
import { act, useState } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { iconShapes } from '@agentmux/client-ui/icons'
import type { AgentPromotionReceipt } from '@agentmux/core/agent-promotion'
import type { AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import { AUTHORED_ICON_DEFINITIONS } from '../../../packages/client-ui/src/theme/icon-authored'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { useAppStore } from '../src/renderer/src/store'
import * as store from '../src/renderer/src/store'
import { FocusContextMenu } from '../src/renderer/src/components/FocusContextMenu'
import { agentContextForSession } from '../src/renderer/src/lib/focus-context'
import { api } from '../src/renderer/src/lib/api'
import { applyConfigEdit } from '../src/shared/config-edit'
import { PromotionSettingsPane } from '../src/renderer/src/components/settings/PromotionSettingsPane'
import { AgentRegionHeader } from '../src/renderer/src/components/AgentRegionHeader'
import { AgentPromotionRecovery } from '../src/renderer/src/components/AgentPromotionRecovery'
import { TopicActionsMenu } from '../src/renderer/src/components/TopicContextMenu'
import { WorkbenchPresentationContext } from '../src/renderer/src/lib/workbench-presentation'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { createWorkspaceLayout } from '@agentmux/layout'

const dom = composerDOM(), original = composerSession('original-agent')
const reference = { displayWorkspaceId: 'workspace', groupId: 'original-group', tabId: 'original-tab', regionId: 'original-region' }
const target = { hostId: 'local', agentSessionId: original.id }
const accepted = { target, source: { ...reference, hostId: target.hostId, sessionId: target.agentSessionId }, operationId: 'old-operation', title: 'Original title' }
const partial: AgentPromotionReceipt = { ...accepted, topicId: 'original-topic', moteSpaceId: 'original-mote', zoneId: 'original-zone', directoryPath: '/original-mote',
  conversation: accepted.source, state: 'partial', stage: 'spatial', diskDurability: 'confirmed', unavailable: [] }
const complete: AgentPromotionReceipt = { ...partial, state: 'complete', stage: 'complete' }
beforeEach(() => {
  const tab = createWorkbenchTab(reference.tabId, { kind: 'agent', phase: 'attached', workspaceId: 'workspace', sessionId: original.id, regionId: reference.regionId })
  useAppStore.setState({ config: composerConfig, sessions: [original], tabs: { [tab.id]: tab }, layouts: { workspace: createWorkspaceLayout(reference.groupId, [tab.id]) },
    activeWorkspaceId: 'workspace', agentComposerDrafts: { [original.id]: 'Keep the original draft' }, spaceZoneBindings: {}, spatialRequests: {}, scratchTopicSnapshots: {}, topicCategories: [], error: null })
})
it('Promotion saves the original policy while preserving Agent work', async () => {
  const write = vi.spyOn(api.config, 'save').mockImplementation(async (requested, expected) => {
    const saved = applyConfigEdit(useAppStore.getState().config!, expected!, requested); useAppStore.setState({ config: saved }); return saved
  })
  await dom.render(<PromotionSettingsPane config={useAppStore.getState().config!} onClose={() => {}} />)
  await act(async () => dom.container.querySelector<HTMLInputElement>('[aria-label="Allow promotion"]')!.click())
  const save = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === 'Save Promotion settings')!
  await act(async () => save.click())
  expect(write).toHaveBeenCalledOnce(); expect(useAppStore.getState().config?.promotion).toEqual({ enabled: false })
  expect(dom.draft(original.id)).toBe('Keep the original draft'); expect(useAppStore.getState().sessions).toEqual([original])
})
it('the actual Agent menu hands Promotion to the exact original Region and shared Takeover stage without association admission', async () => {
  const old = vi.spyOn(api.agentPromotions, 'call'), request = vi.spyOn(useAppStore.getState(), 'requestRegionDerivedAction')
  await dom.render(<WorkbenchPresentationContext.Provider value={{ active: true, retainedRegionId: null, reference }}>
    <AgentRegionHeader name="Original work" executorLabel="Codex" sessionId={original.id} sessionKind="agent" regionId={reference.regionId}
      executionHost={{ id: 'local', label: 'This Mac', cwd: original.workspacePath, configured: true }} readOnly={false} onHistory={undefined} />
  </WorkbenchPresentationContext.Provider>)
  await act(async () => { const trigger = document.querySelector<HTMLButtonElement>('[aria-label^="More actions for"]')!
    trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })); trigger.click() })
  const entry = document.querySelector<HTMLElement>('[data-agent-promotion]')
  expect(entry).not.toBeNull()
  expect(entry?.textContent).toBe('Promotion…')
  expect(entry?.querySelector('svg')?.getAttribute('data-semantic-icon')).toBe('object.promotion')
  expect(iconShapes('object.promotion')).toBe(AUTHORED_ICON_DEFINITIONS['promotion-rise'].shapes)
  await act(async () => entry!.click())
  expect(request).toHaveBeenCalledWith({ tabId: reference.tabId, regionId: reference.regionId, sessionId: original.id,
    runId: original.control.run.runId, actionId: 'mote-promotion' })
  expect(old).not.toHaveBeenCalled(); expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(dom.draft(original.id)).toBe('Keep the original draft')
})
it.each(['mote', 'mote-after-restart', 'foreign-after-restart', 'incoming', 'foreign', 'project', 'unknown'] as const)('the shared Agent menus qualify Promotion using original %s facts', async facts => {
  const org = { reference: { runtimeId: 'runtime', spaceId: 'mote' }, kind: 'mote' as const, organizationId: 'topic', title: 'Research Mote' }
  const coordinator = { ...original, creation: { createOperationId: 'incoming-operation', takeover: {
    source: { hostId: 'local', runtimeId: 'runtime', agentSessionId: 'another-agent', run: null, organization: null },
    destination: { owner: { runtimeId: 'runtime' }, address: { ...reference, spaceId: 'mote', zoneId: 'zone', workspaceId: 'scratch' }, organization: org },
    nature: null,
  } } }
  const session = facts === 'incoming' ? coordinator : original
  const showPromotion = facts !== 'mote' && facts !== 'mote-after-restart' && facts !== 'incoming'
  const priorRun = facts === 'mote-after-restart' || facts === 'foreign-after-restart'
  useAppStore.setState({ sessions: [session] })
  const graph: AgentMuxSpatialGraph | null = facts === 'incoming' || facts === 'unknown' ? null : {
    spaces: [{ spaceId: 'mote', kind: 'mote', topicId: 'topic', name: 'Research Mote', hostId: 'local', directoryPath: original.workspacePath, projectId: null }],
    zones: [
      { zoneId: 'zone', workspaceId: 'scratch', kind: 'home', hostId: 'local', directoryPath: original.workspacePath, branch: null },
      { zoneId: 'project-zone', workspaceId: 'workspace', kind: 'directory', hostId: 'local', directoryPath: original.workspacePath, branch: null },
    ],
    bindings: [{ spaceId: 'mote', zoneId: 'zone' }],
    tabs: [{ tabId: 'saved-tab', workspaceId: facts === 'project' ? 'workspace' : 'scratch',
      zoneId: facts === 'project' ? 'project-zone' : 'zone', name: null, regionIds: ['saved-region'] }],
    regions: [{ tabId: 'saved-tab', regionId: 'saved-region', kind: 'agent', agentSessionId: original.control.agentSessionId,
      runId: priorRun ? 'prior-run' : original.control.run.runId,
      execution: { hostId: facts === 'foreign' || facts === 'foreign-after-restart' ? 'other-host' : 'local', cwd: original.workspacePath } }],
    layouts: {}, tabLayouts: {}, resources: priorRun ? { 'region:saved-region': { agentPresentation: {
      sessionId: original.id, agentSessionId: original.control.agentSessionId, hostId: facts === 'foreign-after-restart' ? 'other-host' : 'local',
    } } } : {},
  }
  const spatial = vi.spyOn(store, 'currentCoreSpatialGraph').mockReturnValue(graph)
  const takeOver = vi.fn()
  const menuItems = () => [...document.querySelectorAll('[role="menuitem"]')].map(item => item.textContent?.trim())
  try {
    await dom.render(<WorkbenchPresentationContext.Provider value={{ active: true, retainedRegionId: null, reference }}>
      <AgentRegionHeader name="Original work" executorLabel="Codex" sessionId={session.id} sessionKind="agent" regionId={reference.regionId}
        executionHost={{ id: 'local', label: 'This Mac', cwd: original.workspacePath, configured: true }} readOnly={false}
        onTakeOver={takeOver} onHistory={() => {}} />
    </WorkbenchPresentationContext.Provider>)
    await act(async () => {
      const trigger = document.querySelector<HTMLButtonElement>('[aria-label^="More actions for"]')!
      trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
      trigger.click()
    })
    expect(Boolean(document.querySelector('[data-agent-promotion]'))).toBe(showPromotion)
    expect(menuItems()).toEqual(expect.arrayContaining(['Take over', 'Conversation history']))
    expect(dom.draft(original.id)).toBe('Keep the original draft')

    const focus = agentContextForSession(session, undefined, 'Original work', composerConfig.workspaces[0], null)
    function FocusFixture() {
      const [open, setOpen] = useState(false)
      return <FocusContextMenu open={open} context={focus} onOpenChange={setOpen} onRename={() => {}} onRestoreFocus={() => {}}>
        <button data-original-focus-agent>Original Focus Agent</button>
      </FocusContextMenu>
    }
    await dom.render(<FocusFixture />)
    await act(async () => {
      const trigger = document.querySelector<HTMLButtonElement>('[data-original-focus-agent]')!
      trigger.focus()
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))
    })
    await vi.waitFor(() => expect(menuItems()).toContain('Conversation history'))
    expect(Boolean(document.querySelector('[data-agent-promotion]'))).toBe(showPromotion)
    expect(menuItems()).toContain('Take over')
    expect(useAppStore.getState().sessions).toEqual([session])
  } finally { spatial.mockRestore() }
})
it('the Topic menu uses the same Promotion symbol while retaining its original Topic owner', async () => {
  const promote = vi.fn()
  await dom.render(<TopicActionsMenu title="Original Topic" pinned={false} onPromote={promote} onCopyPath={() => {}} onCopyLink={() => {}}
    onRename={() => {}} onReveal={() => {}} onTogglePin={() => {}} onEditWiki={() => {}} />)
  const trigger = document.querySelector<HTMLButtonElement>('button')!
  await act(async () => { trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })); trigger.click() })
  const entry = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'Promote to Mote…')!
  expect(entry.querySelector('svg')?.getAttribute('data-semantic-icon')).toBe('object.promotion')
  await act(async () => entry.click())
  await vi.waitFor(() => expect(promote).toHaveBeenCalledOnce())
})

it('the collapsed original Promotion distinguishes a read failure, a retained partial result, and completion', async () => {
  const call = vi.spyOn(api.agentPromotions, 'call').mockRejectedValueOnce(new Error('Old receipt unavailable'))
    .mockResolvedValueOnce({ promotion: partial }).mockResolvedValueOnce({ promotion: complete }).mockResolvedValueOnce({ promotion: null })
  const render = (key: number) => dom.render(<AgentPromotionRecovery key={key} target={target} />)
  const state = () => dom.container.querySelector('summary')?.textContent
  await render(1)
  expect(state()).toBe('Could not read earlier Promotion')
  expect(dom.container.querySelector('details')?.open).toBe(false)
  expect(dom.container.textContent).toContain('Old receipt unavailable')
  await render(2)
  expect(state()).toBe('Earlier Promotion partially complete')
  expect(dom.container.querySelector('details')?.open).toBe(false)
  await render(3)
  expect(state()).toBe('Earlier Promotion completed')
  expect(dom.container.querySelector('button')).toBeNull()
  await render(4)
  expect(state()).toBeUndefined()
  expect(call.mock.calls).toEqual(Array.from({ length: 4 }, () => ['agent.promote.inspect', { target }]))
})

it.each(['inside', 'outside'] as const)('continues the exact old Promotion once and preserves %s focus', async focus => {
  const pending = Promise.withResolvers<{ promotion: AgentPromotionReceipt }>()
  const call = vi.spyOn(api.agentPromotions, 'call').mockResolvedValueOnce({ promotion: partial }).mockReturnValueOnce(pending.promise)
  await dom.render(<><AgentPromotionRecovery target={target} /><button data-other>Other action</button></>)
  const details = dom.container.querySelector('details')!
  details.open = true
  const summary = details.querySelector('summary')!, button = details.querySelector('button')!, status = details.querySelector('[role="status"]')!
  button.focus()
  await act(async () => { button.click(); button.click() })
  expect(details.querySelector('button')).toBe(button)
  expect(button.textContent).toBe('Continuing Promotion…')
  expect(button.getAttribute('aria-disabled')).toBe('true')
  expect(document.activeElement).toBe(button)
  expect(details.querySelector('[role="status"]')).toBe(status)
  expect(status.textContent).toBe('Continuing Promotion…')
  await act(async () => button.click())
  expect(call.mock.calls).toEqual([['agent.promote.inspect', { target }], ['agent.promote.apply', accepted]])
  const other = dom.container.querySelector<HTMLButtonElement>('[data-other]')!
  if (focus === 'outside') other.focus()
  await act(async () => pending.resolve({ promotion: complete }))
  expect(details.querySelector('summary')).toBe(summary)
  expect(summary.textContent).toBe('Earlier Promotion completed')
  expect(details.querySelector('button')).toBeNull()
  expect(document.activeElement).toBe(focus === 'inside' ? summary : other)
})

it('a new target does not inherit the previous original receipt or its late response', async () => {
  const pending = Promise.withResolvers<{ promotion: AgentPromotionReceipt }>()
  const read = Promise.withResolvers<{ promotion: AgentPromotionReceipt | null }>()
  const otherTarget = { ...target, hostId: 'other-host' }
  const call = vi.spyOn(api.agentPromotions, 'call').mockResolvedValueOnce({ promotion: partial })
    .mockReturnValueOnce(pending.promise).mockReturnValueOnce(read.promise)
  await dom.render(<AgentPromotionRecovery target={target} />)
  const originalDetails = dom.container.querySelector('details')!
  originalDetails.open = true
  await act(async () => originalDetails.querySelector('button')!.click())
  await dom.render(<AgentPromotionRecovery target={otherTarget} />)
  expect(dom.container.querySelector('details')).toBeNull()
  await act(async () => read.reject(new Error('Other original receipt unavailable')))
  await act(async () => pending.resolve({ promotion: complete }))
  expect(dom.container.querySelector('summary')?.textContent).toBe('Could not read earlier Promotion')
  expect(dom.container.textContent).toContain('Other original receipt unavailable')
  expect(dom.container.textContent).not.toContain('Original title')
  expect(call.mock.calls).toEqual([['agent.promote.inspect', { target }], ['agent.promote.apply', accepted], ['agent.promote.inspect', { target: otherTarget }]])
})

it('simultaneous and remounted readers follow one original Promotion until the live request clears', async () => {
  const pending = Promise.withResolvers<{ promotion: AgentPromotionReceipt }>()
  const call = vi.spyOn(api.agentPromotions, 'call').mockResolvedValueOnce({ promotion: partial }).mockResolvedValueOnce({ promotion: partial })
    .mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ promotion: complete })
  try {
    await dom.render(<><AgentPromotionRecovery key="first" target={target} /><AgentPromotionRecovery key="second" target={target} /></>)
    for (const details of dom.container.querySelectorAll('details')) details.open = true
    const [first, second] = [...dom.container.querySelectorAll('button')]
    await act(async () => { first!.click(); second!.click() })
    expect([first?.textContent, second?.textContent]).toEqual(['Continuing Promotion…', 'Continuing Promotion…'])
    expect(call.mock.calls).toEqual([['agent.promote.inspect', { target }], ['agent.promote.inspect', { target }], ['agent.promote.apply', accepted]])

    await dom.render(null)
    await dom.render(<><AgentPromotionRecovery target={target} /><button data-other>Other action</button></>)
    const details = dom.container.querySelector('details')!
    expect(details).not.toBeNull()
    details.open = true
    expect(details.querySelector('[role="status"]')?.textContent).toBe('Continuing Promotion…')
    await act(async () => details.querySelector('button')!.click())
    expect(call).toHaveBeenCalledTimes(3)

    const other = dom.container.querySelector<HTMLButtonElement>('[data-other]')!
    other.focus()
    await act(async () => pending.resolve({ promotion: complete }))
    expect(details.querySelector('summary')?.textContent).toBe('Earlier Promotion completed')
    expect(document.activeElement).toBe(other)

    await dom.render(null)
    await dom.render(<AgentPromotionRecovery target={target} />)
    expect(dom.container.querySelector('summary')?.textContent).toBe('Earlier Promotion completed')
    expect(call.mock.calls.at(-1)).toEqual(['agent.promote.inspect', { target }])
    expect(call).toHaveBeenCalledTimes(4)
  } finally { await act(async () => pending.resolve({ promotion: complete })) }
})

it('a failed continuation clears the original pending request and allows the same explicit recovery', async () => {
  const pending = Promise.withResolvers<{ promotion: AgentPromotionReceipt }>()
  const call = vi.spyOn(api.agentPromotions, 'call').mockResolvedValueOnce({ promotion: partial })
    .mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ promotion: complete })
  try {
    await dom.render(<AgentPromotionRecovery target={target} />)
    dom.container.querySelector('details')!.open = true
    await dom.click('details button')
    await dom.render(null)
    await dom.render(<AgentPromotionRecovery target={target} />)
    expect(dom.container.querySelector('details button')?.getAttribute('aria-disabled')).toBe('true')
    await act(async () => pending.reject(new Error('The continuation response was lost')))
    expect(dom.container.querySelector('summary')?.textContent).toBe('Earlier Promotion continuation unconfirmed')
    expect(dom.container.querySelector('[role="status"]')?.textContent).toBe('The continuation response was lost')
    dom.container.querySelector('details')!.open = true
    await dom.click('details button')
    expect(call.mock.calls).toEqual([['agent.promote.inspect', { target }], ['agent.promote.apply', accepted], ['agent.promote.apply', accepted]])
    expect(dom.container.querySelector('summary')?.textContent).toBe('Earlier Promotion completed')
  } finally { await act(async () => pending.resolve({ promotion: complete })) }
})
