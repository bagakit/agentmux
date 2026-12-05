import { fixturePath as _hygiene_fixturePath } from "../../scripts/lib/fixture-values.mjs"
import { act, type ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './client-ui-render'
import { createAgentInformationRoot } from './agent-information-root'
import { afterEach, beforeEach, vi } from 'vitest'
import type { AppConfig, SessionSnapshot } from '../../src/shared/contracts'
import { useAppStore } from '../../src/renderer/src/store'

export const composerConfig: AppConfig = {
  version: 9, hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }],
  executors: { codex: { label: 'Codex', providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: true } },
  workspaces: [{ id: 'workspace', name: 'Project', hostId: 'local', path: _hygiene_fixturePath("repo"), kind: 'folder' }],
  appearance: { terminalTheme: 'graphite' },
  browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }
}
export function composerSession(id = 'agent-1', providerId = 'codex'): Extract<SessionSnapshot, { kind: 'agent' }> {
  return {
    id, kind: 'agent', providerId, executorId: providerId, hostId: 'local', workspacePath: _hygiene_fixturePath("repo"),
    promptSubmissionPredecessor: null, agentSessionUpdatedAt: 1, label: providerId, createdAt: 1, updatedAt: 1, latestOutputBytes: 0, processState: 'running',
    status: { state: 'running', source: 'run-process', observedAt: 1 },
    capabilities: { terminal: true, timeline: 'complete-events', permission: 'observe', providerResume: true, replyCorrelation: 'none' },
    control: { kind: 'agent', hostId: 'local', agentSessionId: id, run: { runId: `run-${id}` } }
  }
}

/** Real Store + React + rich input. Only native desktop calls are mocked by the individual tests. */
export function composerDOM(options?: { agentInformation?: boolean }) {
  const initial = useAppStore.getState()
  let container: HTMLDivElement
  let overlayHost: HTMLDivElement
  let root: Root
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    overlayHost = document.createElement('div')
    overlayHost.dataset.overlayHost = ''
    document.body.append(container, overlayHost)
    root = options?.agentInformation ? createAgentInformationRoot(container) : createRoot(container)
    useAppStore.setState({ config: composerConfig, sessions: [composerSession()], error: null,
      agentNames: {}, agentComposerDrafts: { 'agent-1': 'Keep my draft' }, agentSteerQueues: {} })
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    overlayHost.remove()
    useAppStore.setState(initial, true)
    vi.restoreAllMocks()
  })
  const editor = () => {
    const input = container.querySelector<HTMLElement>('[role="textbox"]')
    if (!input) throw new Error('Expected a mounted Composer editor')
    return input
  }
  async function press(key: string, options: KeyboardEventInit = {}, target = editor()) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })
    await act(async () => { target.dispatchEvent(event) })
    return event
  }
  return {
    editor,
    editorText: () => (editor() as HTMLElement & { editor: import('@tiptap/core').Editor }).editor.getText({ blockSeparator: '\n' }),
    press,
    get container() { return container },
    render: async (element: ReactNode) => { await act(async () => root.render(element)) },
    click: async (selector: string) => {
      const button = container.querySelector<HTMLButtonElement>(selector)
      if (!button) throw new Error(`Missing button: ${selector}`)
      await act(async () => button.click())
    },
    /** AgentAvatar 的 disclosure 由指针进入打开（不是原生 popover），所以要能模拟这一下。
     *  React 的 `onPointerEnter` 是从冒泡的 `pointerover` 合成的，直接发 `pointerenter` 到不了。 */
    hover: async (selector: string) => {
      const target = container.querySelector<HTMLElement>(selector)
      if (!target) throw new Error(`Missing element: ${selector}`)
      await act(async () => {
        target.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
      })
    },
    draft: (id = 'agent-1') => useAppStore.getState().agentComposerDrafts[id]
  }
}
