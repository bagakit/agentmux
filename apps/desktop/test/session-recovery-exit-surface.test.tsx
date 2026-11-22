// @vitest-environment happy-dom
import { act } from 'react'
import type { Editor } from '@tiptap/core'
import { beforeEach, expect, it, vi } from 'vitest'
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => <div data-live-terminal /> }))
import { SessionPane } from '../src/renderer/src/components/SessionPane'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { agentContextForSession } from '../src/renderer/src/lib/focus-context'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { recoveryExitSession } from './helpers/recovery-exit-fixture'

const dom = composerDOM()
beforeEach(() => {
  vi.spyOn(api.sessions, 'historyPage').mockResolvedValue({ items: [], source: 'unavailable' } as never)
  vi.spyOn(api.sessions, 'historySources').mockResolvedValue([])
  vi.spyOn(api.sessions, 'recover').mockRejectedValue(new Error('No fixture lifecycle action is authorized'))
  vi.spyOn(api.sessions, 'write').mockRejectedValue(new Error('No fixture input is authorized'))
})
async function mount(kind = 'recovery-failed') {
  const session = recoveryExitSession(kind)
  const tab = createWorkbenchTab('original-tab', { regionId: 'original-region', workspaceId: 'workspace', kind: 'agent', phase: 'attached', sessionId: session.id })
  useAppStore.setState({ sessions: [session], pendingAgentLaunches: {}, recoveryCandidates: [],
    tabs: { [tab.id]: tab }, activeWorkspaceId: 'workspace', viewModes: { [session.id]: 'terminal' },
    timelines: {}, agentComposerDrafts: { [session.id]: 'Original unsent draft' }, agentSteerQueues: {} })
  await dom.render(<SessionPane sessionId={session.id} surfaceKind="agent" visible interactiveResize={false}
    linkOrigin={{ workspaceId: 'workspace', tabGroupId: 'original-group', tabId: tab.id, regionId: 'original-region' }} />)
  return { session, tab }
}
it('shows the current recovery exit, original phase/count/error and exact identifiers in the actual Pane and Focus', async () => {
  const { session, tab } = await mount()
  expect(dom.container.querySelector('.full-page-loading .surface-state__title')?.textContent).toBe('Recovery process exited')
  const details = [...dom.container.querySelectorAll('details')].find(item => item.textContent?.includes('Retained Run'))!
  await act(async () => details.querySelector('summary')!.click())
  expect(details.open).toBe(true)
  expect(details.textContent).toContain('current-run')
  expect(details.textContent).toContain('Recovery phasepaused')
  expect(details.textContent).toContain('Recovery attempts2 of 2')
  expect(details.textContent).toContain(session.continuity!.error)
  expect(agentContextForSession(session, undefined, undefined, composerConfig.workspaces[0], null).detail)
    .toBe('Recovery process exited · Exit code 1')
  expect([...dom.container.querySelectorAll('button')].some(button => button.textContent?.includes('Restore original'))).toBe(true)
  expect(useAppStore.getState().tabs[tab.id]).toBe(tab)
  expect(useAppStore.getState().agentComposerDrafts[session.id]).toBe('Original unsent draft')
  expect(api.sessions.recover).not.toHaveBeenCalled(); expect(api.sessions.write).not.toHaveBeenCalled()
})
it.each(['ordinary-exit', 'previous-attempt', 'foreign-session'])('keeps %s separate from a current recovery failure', async kind => {
  const { session } = await mount(kind)
  expect(dom.container.querySelector('.full-page-loading .surface-state__title')?.textContent).toBe('Agent process exited')
  const details = [...dom.container.querySelectorAll('details')].find(item => item.textContent?.includes('Retained Run'))!
  expect(details.textContent).not.toContain('Recovery operation')
  expect(details.textContent).not.toContain('startup request was rejected')
  expect(agentContextForSession(session, undefined, undefined, composerConfig.workspaces[0], null).detail)
    .toBe('Agent process exited · Exit code 1')
})
it('keeps a missing cause explicitly unknown without inventing an error', async () => {
  await mount('unknown-cause')
  expect(dom.container.textContent).toContain('The recovery attempt did not report a specific cause.')
  expect(dom.container.textContent).not.toContain('startup request was rejected')
})
it('uses an exact retained error when no exit code was observed', async () => {
  const { session } = await mount('no-exit-code')
  expect(agentContextForSession(session, undefined, undefined, composerConfig.workspaces[0], null).detail).toBe(session.continuity!.error)
})
it('keeps a healthy Run free of old failure copy and preserves its terminal and draft', async () => {
  const { session } = await mount('healthy')
  expect(dom.container.querySelector('[data-live-terminal]')).not.toBeNull()
  expect(dom.container.querySelector('.full-page-loading .surface-state__title')).toBeNull()
  expect(dom.container.textContent).not.toContain('Recovery process exited')
  expect(dom.container.textContent).not.toContain('startup request was rejected')
  expect(useAppStore.getState().agentComposerDrafts[session.id]).toBe('Original unsent draft')
})

it.each(['connecting', 'unconfirmed'] as const)('keeps one original editor from %s into Activity and through temporary observation loss', async phase => {
  const session = recoveryExitSession('healthy')
  const tab = createWorkbenchTab('original-tab', { regionId: 'original-region', workspaceId: 'workspace', kind: 'agent', phase: 'attached', sessionId: session.id })
  const draft = 'Original unsent draft\nSecond line'
  const pendingAgentLaunches = phase === 'unconfirmed' ? {
    [session.id]: { events: [], overflowed: false,
      created: { ...session.control, providerId: session.providerId, executorId: session.executorId,
        workspacePath: session.workspacePath, retiredRuns: [], createdAt: session.createdAt, updatedAt: session.updatedAt },
      projectionFailures: [{ step: 'session' as const, message: 'Original snapshot unavailable' }] }
  } : {}
  useAppStore.setState({ sessions: [], pendingAgentLaunches, recoveryCandidates: [],
    tabs: { [tab.id]: tab }, activeWorkspaceId: 'workspace', viewModes: { [session.id]: 'activity' },
    timelines: {}, agentComposerDrafts: { [session.id]: draft } })
  await dom.render(<SessionPane sessionId={session.id} surfaceKind="agent" visible interactiveResize={false}
    linkOrigin={{ workspaceId: 'workspace', tabGroupId: 'original-group', tabId: tab.id, regionId: 'original-region' }} />)

  const connecting = dom.container.querySelector(`[data-agent-surface-mode="${phase}"]`)!
  const editor = connecting.querySelector<HTMLElement & { editor: Editor }>('.tiptap')!
  expect(editor.getAttribute('contenteditable')).toBe('false')
  expect(editor.editor.getText({ blockSeparator: '\n' })).toBe(draft)
  const instance = editor.editor
  await act(async () => useAppStore.setState({ sessions: [session], pendingAgentLaunches: {} }))
  const activity = dom.container.querySelector('[data-agent-surface-mode="activity"]')!
  const activeEditor = activity.querySelector<HTMLElement & { editor: Editor }>('.tiptap')!
  expect(activeEditor.editor === instance, 'the original Tiptap editor instance').toBe(true)
  expect(activeEditor === editor, 'the original mounted editor DOM').toBe(true)
  expect(editor.getAttribute('contenteditable')).toBe('true')
  expect(editor.editor.state.selection.from).toBe(editor.editor.state.doc.content.size - 1)

  await act(async () => { instance.commands.setTextSelection({ from: 2, to: 7 }) })
  await act(async () => useAppStore.setState({ sessions: [] }))
  expect(dom.container.querySelector('[data-agent-surface-mode="connecting"] .tiptap') === editor).toBe(true)
  expect(editor.getAttribute('contenteditable')).toBe('false')
  await act(async () => useAppStore.setState({ sessions: [session] }))
  expect(dom.container.querySelector('[data-agent-surface-mode="activity"] .tiptap') === editor).toBe(true)
  expect(editor.getAttribute('contenteditable')).toBe('true')
  expect(instance.state.selection).toMatchObject({ from: 2, to: 7 })
  expect(instance.getText({ blockSeparator: '\n' })).toBe(draft)
  expect(useAppStore.getState().agentComposerDrafts[session.id]).toBe(draft)
  expect(useAppStore.getState().sessions[0]?.control).toEqual(session.control)
  await act(async () => {
    instance.commands.setTextSelection(instance.state.doc.content.size - 1)
    instance.commands.insertContent('!')
  })
  expect(dom.draft(session.id)).toBe(`${draft}!`)
  await act(async () => { instance.commands.undo() })
  expect(dom.draft(session.id)).toBe(draft)
  expect(api.sessions.recover).not.toHaveBeenCalled()
  expect(api.sessions.write).not.toHaveBeenCalled()
})
