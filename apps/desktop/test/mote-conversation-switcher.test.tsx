// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileReadResult } from '@agentmux/core/files'
import type { MoteDefaultConversation } from '@agentmux/core/mote-preferences'
import { api } from '../src/renderer/src/lib/api'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { useAppStore } from '../src/renderer/src/store'
import { createMoteApp, moteClick, type MoteAppFixture } from './fixtures/mote-app'
import { defaultAgent, defaultTab, moteTopics, neighborAgent, neighborTab, scratchWorkspace } from './fixtures/mote-workface'

const main: MoteDefaultConversation = {
  hostId: 'local', sessionId: defaultAgent.id, displayWorkspaceId: scratchWorkspace.id, groupId: 'mote-group',
  tabId: defaultTab.id, regionId: defaultTab.layout.activeRegionId
}
let app: MoteAppFixture
let current: MoteDefaultConversation | null
const frame = () => app.container.querySelector<HTMLElement>('.mote-space-frame[data-mote-space]')!
const trigger = () => frame().querySelector<HTMLButtonElement>('[data-mote-conversation-switcher] button')!
const popup = () => document.querySelector<HTMLElement>('[data-mote-switcher-dialog]')!
const mainRow = () => popup().querySelector<HTMLButtonElement>('button[data-mote-main-entry]')!
const memberRow = () => popup().querySelector<HTMLButtonElement>(`[data-mote-member="${neighborAgent.id}"] button`)!
async function openPicker() {
  expect(trigger()).not.toBeNull()
  await moteClick(trigger())
  expect(popup()).not.toBeNull()
  return popup()
}
async function closeWithEscape(dialog = popup()) {
  await act(async () => dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await vi.waitFor(() => expect(dialog.isConnected).toBe(false))
}
async function selectPage(page: string) {
  const tab = frame().querySelector<HTMLButtonElement>(`[role="tab"][data-surface-mode="${page}"]`)!
  await moteClick(tab)
  expect(tab.getAttribute('aria-selected')).toBe('true')
}
function visibleEditor() {
  return [...frame().querySelectorAll<HTMLElement>('.workbench-context-frame [aria-label="Message Agent"][contenteditable="true"]')]
    .find(editor => !editor.closest('[hidden], [inert], [aria-hidden="true"]'))
}
function execution() {
  const state = useAppStore.getState()
  return { tabs: state.tabs, drafts: state.agentComposerDrafts, queues: state.agentSteerQueues, runs: state.sessions.map(session => session.control) }
}

const unconfirmedFile: FileReadResult = {
  resource: null, result: { status: 'unknown', code: 'SAVED_MOTE_FILE_UNAVAILABLE', message: 'Saved file temporarily unavailable.' }
}
async function enterSeparateQuestion(picker: HTMLElement, question: string) {
  await moteClick(picker.querySelector<HTMLElement>('[data-mote-conversation-actions] summary')!)
  const field = picker.querySelector<HTMLTextAreaElement>('textarea[aria-label="想讨论的问题"]')!
  const prepare = picker.querySelector<HTMLButtonElement>('button[aria-label="准备独立讨论草稿"]')!
  expect(prepare.disabled).toBe(true)
  expect(prepare.textContent).toBe('打开草稿')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, question)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(prepare.disabled).toBe(false)
  return prepare
}

beforeEach(() => {
  app = createMoteApp()
  useLauncherState.setState({ drafts: {}, persistenceIssue: null })
  current = main
  vi.spyOn(api.files, 'readDirectory').mockResolvedValue([])
  vi.spyOn(api.demands, 'list').mockResolvedValue([])
  vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
  vi.spyOn(api.moteDialogue, 'read').mockImplementation(async ({ target }) => ({
    main: { target, identity: { hostId: 'local', moteId: moteTopics[0]!.id }, status: 'ready', resource: null,
      documentRevision: 'preferences', roleRevision: 'original-main', current, issue: null },
    links: [], incarnation: 'links', throughSequence: 0, next: null, coverage: 'linked-sources-only', sourceStatus: 'read', sourceIssue: null
  }))
  useAppStore.setState(state => ({ agentComposerDrafts: { ...state.agentComposerDrafts, [neighborAgent.id]: 'Member unsent' } }))
})
afterEach(async () => { await app.dispose() })

describe('Mote conversation switcher', () => {
  it('marks only the original visible conversation and keeps both editors and drafts when switching', async () => {
    await app.mount()
    const before = execution()
    const mainEditor = visibleEditor()
    expect(mainEditor).toBeDefined()
    await openPicker()
    expect(mainRow().getAttribute('aria-current')).toBe('page')
    expect(memberRow().hasAttribute('aria-current')).toBe(false)
    await moteClick(memberRow())
    expect(popup()).toBeNull()
    expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ tabId: neighborTab.id, regionId: neighborTab.layout.activeRegionId })
    expect(trigger().textContent).toContain('Other goal')
    expect(document.activeElement).not.toBe(trigger())
    const memberEditor = visibleEditor()
    expect(memberEditor).toBeDefined()
    expect(memberEditor).not.toBe(mainEditor)
    await openPicker()
    expect(mainRow().hasAttribute('aria-current')).toBe(false)
    expect(memberRow().getAttribute('aria-current')).toBe('page')
    await moteClick(mainRow())
    expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ tabId: main.tabId, regionId: main.regionId })
    expect(visibleEditor()).toBe(mainEditor)
    await openPicker()
    await moteClick(memberRow())
    expect(visibleEditor()).toBe(memberEditor)
    expect(execution()).toEqual(before)
    expect(app.launch).not.toHaveBeenCalled()
    expect(app.send).not.toHaveBeenCalled()
    expect(app.enqueue).not.toHaveBeenCalled()
    expect(app.stop).not.toHaveBeenCalled()
  })

  it('shows the exact Main title and reveals the full original titles by focus and search', async () => {
    const mainName = 'Ship the launch review after reconciling the original evidence'
    const memberName = 'Compare the source notes and reconcile the remaining review questions'
    const elsewhere = { ...createWorkbenchTab('other-main-placement', {
      kind: 'agent', phase: 'attached', workspaceId: scratchWorkspace.id,
      sessionId: defaultAgent.id, regionId: 'other-main-region'
    }, 'Same Agent in a different tab'), topicId: moteTopics[0]!.id }
    useAppStore.setState(state => {
      const layout = state.layouts[scratchWorkspace.id]!
      return {
        tabs: { [elsewhere.id]: elsewhere, ...state.tabs, [defaultTab.id]: { ...defaultTab, name: mainName }, [neighborTab.id]: { ...neighborTab, name: memberName } },
        layouts: { ...state.layouts, [scratchWorkspace.id]: { ...layout, groups: layout.groups.map(group => ({
          ...group, tabOrder: [elsewhere.id, ...group.tabOrder]
        })) } }
      }
    })
    await app.mount()
    expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ tabId: main.tabId, regionId: main.regionId })
    expect(trigger().querySelector('.mote-cooperation__main-short-title')?.textContent, trigger().outerHTML).toBe(mainName)
    expect(trigger().textContent).not.toContain('Same Agent in a different tab')
    const picker = await openPicker()
    const mainTarget = mainRow(), memberTarget = memberRow()
    const tooltip = () => document.querySelector('.workbench-tab-name-tooltip[role="tooltip"]')
    await act(async () => mainTarget.focus())
    await vi.waitFor(() => expect(tooltip()?.textContent).toBe(mainName))
    expect(document.activeElement).toBe(mainTarget)
    await act(async () => memberTarget.focus())
    await vi.waitFor(() => expect(tooltip()?.textContent).toBe(memberName))
    expect(document.activeElement).toBe(memberTarget)
    expect(memberTarget.querySelector('strong')?.hasAttribute('title')).toBe(false)

    const search = picker.querySelector<HTMLInputElement>('[aria-label="查找对话"]')!
    expect(search.placeholder).toBe('查找成员对话…')
    await act(async () => {
      search.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'remaining review questions')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(memberRow()).toBe(memberTarget)
    expect(picker.querySelector('[data-mote-team]')?.hasAttribute('data-searching')).toBe(true)
    expect(memberRow().querySelector('strong')?.textContent).toBe(memberName)
    expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ tabId: main.tabId, regionId: main.regionId })
  })

  it('keeps the original discussion title through the Threads list and reader when only a generic label is available', async () => {
    const subject = 'Review the original source notes'
    useAppStore.setState(state => ({ tabs: { ...state.tabs, [neighborTab.id]: { ...neighborTab, name: subject } } }))
    await app.mount()
    await openPicker()
    expect(memberRow().textContent).toContain(subject)
    await closeWithEscape()
    await selectPage('threads')
    const row = () => frame().querySelector<HTMLElement>(`.mote-cooperation--threads [data-mote-member="${neighborAgent.id}"]`)!
      .closest<HTMLButtonElement>('[data-mote-conversation-choice]')!
    expect(row().textContent).toContain(subject)
    expect(row().getAttribute('aria-label')).toBe('阅读 ' + subject)
    await moteClick(row())
    expect(frame().querySelector('.mote-cooperation--threads [data-mote-conversation-pane]:not([hidden]) header strong')?.textContent).toBe(subject)
    await act(async () => useAppStore.setState(state => ({ agentNames: { ...state.agentNames, [neighborAgent.id]: 'My named reviewer' } })))
    await vi.waitFor(() => expect(row().textContent).toContain('My named reviewer'))
  })

  it('does not report a background selection on the thread directory or expose background controls on other pages', async () => {
    await app.mount()
    await openPicker()
    await moteClick(memberRow())
    await selectPage('threads')
    await openPicker()
    expect(popup().querySelector('[aria-current="page"]')).toBeNull()
    expect(trigger().textContent).toBe('对话')
    await closeWithEscape()
    for (const page of ['profile', 'ideas', 'calendar']) {
      await selectPage(page)
      expect(frame().querySelector('[data-mote-conversation-switcher], [data-mote-main-agent-trigger], .mote-main-history__trigger')).toBeNull()
      expect(popup()).toBeNull()
    }
  })

  it('separates destinations and management, and Escape returns focus to the right control', async () => {
    await app.mount()
    const before = execution(), switcher = trigger()
    await act(async () => switcher.focus())
    const picker = await openPicker()
    expect(picker.querySelector('[data-mote-conversation-actions] summary')?.textContent).toBe('新建独立讨论')
    expect(picker.querySelector('[data-mote-main-agent-change]')).toBeNull()
    await closeWithEscape()
    await vi.waitFor(() => expect(document.activeElement).toBe(switcher))
    const management = frame().querySelector<HTMLButtonElement>('[data-mote-main-agent-trigger]')!
    await moteClick(management)
    const menu = document.querySelector<HTMLElement>('[data-mote-main-agent-dialog]')!
    expect(menu.querySelector('[data-mote-main-agent-change]')?.textContent).toBe('更换主 Agent…')
    expect(menu.textContent).toContain('新消息交给新 Agent，原对话和草稿保留。')
    expect([...menu.querySelectorAll('button')].some(button => button.textContent === '刷新主 Agent 状态')).toBe(true)
    expect(menu.textContent).not.toContain('Mote 设置')
    expect(menu.textContent).not.toContain('原工作区')
    expect(menu.textContent).not.toContain('新建独立讨论')
    await closeWithEscape(menu)
    await vi.waitFor(() => expect(document.activeElement).toBe(management))
    expect(execution()).toEqual(before)
    expect(app.launch).not.toHaveBeenCalled()
  })

  it('prepares a separate visible draft without sending it or moving either existing draft', async () => {
    vi.spyOn(api.files, 'readPublic').mockResolvedValue(unconfirmedFile)
    await app.mount()
    const before = execution(), picker = await openPicker(), question = '确认独立讨论的下一步'
    const prepare = await enterSeparateQuestion(picker, question)
    expect(execution()).toEqual(before)
    await moteClick(prepare)
    const state = useAppStore.getState(), selection = state.workbenchSpaceSelection!
    expect(selection.tabId).not.toBe(main.tabId)
    expect(state.tabs[selection.tabId!]?.regions[selection.regionId!]?.kind).toBe('launcher')
    expect(state.agentComposerDrafts[selection.regionId!]).toBe(question)
    expect(state.agentComposerDrafts[defaultAgent.id]).toBe(before.drafts[defaultAgent.id])
    expect(state.agentComposerDrafts[neighborAgent.id]).toBe(before.drafts[neighborAgent.id])
    expect(frame().querySelector('.mote-workface__original:not([hidden])')).not.toBeNull()
    expect(popup()).toBeNull()
    expect(execution().runs).toEqual(before.runs)
    expect(app.launch).not.toHaveBeenCalled()
    expect(app.send).not.toHaveBeenCalled()
  })

  it('retains the preparation draft without interrupting a later visit when the source read returns', async () => {
    await app.mount()
    const question = '保留尚未准备的原问题', prepare = await enterSeparateQuestion(await openPicker(), question)
    const before = execution()
    let release!: (result: FileReadResult) => void
    const originalRead = new Promise<FileReadResult>(resolve => { release = resolve })
    const readFiles = vi.spyOn(api.files, 'readPublic').mockReturnValue(originalRead)
    await moteClick(prepare)
    expect(readFiles).toHaveBeenCalled()
    await selectPage('profile')
    await act(async () => release(unconfirmedFile))
    expect(frame().getAttribute('data-mote-page')).toBe('profile')
    expect(popup()).toBeNull()
    expect(execution()).toEqual(before)
    expect(Object.values(useLauncherState.getState().drafts).some(draft => draft.prompt === question)).toBe(true)
    expect(app.launch).not.toHaveBeenCalled()
  })

  it('leaves out search when the only destination is Main and labels unstarted Main without selecting it', async () => {
    current = null
    useAppStore.setState(state => {
      const layout = state.layouts[scratchWorkspace.id]!
      return {
        tabs: Object.fromEntries(Object.entries(state.tabs).filter(([id]) => id !== neighborTab.id && id !== defaultTab.id)),
        layouts: { ...state.layouts, [scratchWorkspace.id]: { ...layout, groups: layout.groups.map(group => ({ ...group,
          tabOrder: group.tabOrder.filter(id => id !== neighborTab.id && id !== defaultTab.id) })) } }
      }
    })
    await app.mount()
    await openPicker()
    expect(mainRow().textContent).toContain('发送第一条消息后开始')
    expect(mainRow().hasAttribute('aria-current')).toBe(false)
    expect(popup().querySelector('[aria-label="查找对话"], [data-mote-member]')).toBeNull()
    expect(popup().textContent).not.toContain('成员对话')
    expect(app.launch).not.toHaveBeenCalled()
  })
})
