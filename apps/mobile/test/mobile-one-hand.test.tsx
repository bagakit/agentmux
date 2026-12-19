import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MobileApp } from '../src/MobileApp'
import { createBrowserPlatform } from '../src/platform/browser'
import { emptyDeviceWorkface, getDeviceWorkface } from '../src/recovery/device-workface'
import type { MobilePresentationRoute } from '../src/recovery/presentation-route'
import { button, click, editor, fixture, mount, mounted, paste, waitForElement } from './conversation-fixture'

const sid = 'session-original'
const draft = '还没发送的中文草稿，保留原来的输入位置和对话。'.repeat(6)
const shortcuts = '.mobile-conversation__composer .mobile-session-shortcuts'
const connected = { state: 'connected' as const, message: '原 Host' }
beforeEach(async () => {
  localStorage.clear()
  window.history.replaceState(null, '')
  await getDeviceWorkface().replaceBackup(emptyDeviceWorkface())
})
afterEach(async () => {
  for (const item of mounted.splice(0)) { await act(async () => item.root.unmount()); item.element.remove() }
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function expectFocus(trigger: HTMLButtonElement, reason: string) {
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(document.activeElement === trigger, reason).toBe(true)
  }, { timeout: 4000, interval: 20 })
}

async function resize(width: number) {
  await act(async () => {
    vi.stubGlobal('innerWidth', width)
    window.dispatchEvent(new Event('resize'))
    await new Promise(resolve => requestAnimationFrame(resolve))
    if (width === 844) await import('../src/navigation/MobileSpatialNavigation')
  })
}

async function open(primary: MobilePresentationRoute['primary'] = 'focus') {
  const f = fixture()
  const provider = f.client.catalog().find(entry => entry.postureControl)!
  f.sessions.set(sid, { ...f.sessions.get(sid)!, providerId: provider.id })
  const owner = getDeviceWorkface()
  const identity = { name: '原会话', project: '原项目' }
  const mote = { spaceId: 'original-mote', name: '原搭档' }
  await owner.updatePresentation({ selectedSessionId: sid, hostUrl: '', panel: 'conversation' },
    { primary, showSession: true, showGoalWork: false, profile: null, identity: primary === 'mote' ? { ...identity, mote } : identity,
      ...(primary === 'mote' ? { moteView: { spaceId: mote.spaceId, section: 'threads', detail: true, directAgent: true } } : {}) })
  f.client.ensureAgentContinuity = vi.fn()
  f.client.forwardRpc = vi.fn().mockImplementation(async (method, params) => {
    if (method === 'space.ls') return { catalog: { spaces: [], zones: [], tabs: [], regions: [], bindings: [], locations: [], agentPresentation: [] } }
    if (method === 'agent.inspect') return { session: f.client.agentSession(params.agentSessionId), displayName: { override: null, availability: 'observed' } }
    if (method === 'goal.ls') return { goals: [] }
    if (method === 'topic.category.ls') return { categories: [], unavailable: [] }
    if (method === 'app.snapshot') return { agents: [] }
    throw new Error('Unexpected observation: ' + method)
  })
  const { element } = await mount(<MobileApp client={f.client} connection={connected} platform={createBrowserPlatform()} restoreWorkface />)
  const dock = await waitForElement(element, shortcuts)
  const header = element.querySelector<HTMLElement>('.mobile-header')!
  return { f, owner, element, dock, header, original: editor(element) }
}

it.each([[320, 'browser back'], [390, 'close button']] as const)('keeps the original editor, tools and action trigger through %ipx %s', async (width, close) => {
  await resize(width)
  const { f, element, header, dock, original } = await open()
  const actions = button(dock, '当前对话操作')
  expect(actions).not.toBe(button(header, '当前对话操作'))
  await paste(element, draft)
  const model = await waitForElement(element, '.mobile-model-picker')
  const commands = button(element, 'Choose a command')
  const send = button(element, 'Send')
  const posture = await waitForElement(element, '.mobile-posture-picker button')
  const tools = [commands, send, posture, model, button(element, 'Show the message tool row'), button(element, 'Reference files for the Agent to read')]
  actions.focus()
  await click(actions)
  const sheet = await waitForElement(document.body, '.mobile-sheet--agent')
  expect(sheet.textContent).toContain('当前对话')
  expect(editor(element)).toBe(original)
  for (const tool of tools) expect(tool.isConnected, tool.getAttribute('aria-label')!).toBe(true)
  if (close === 'browser back') await act(async () => { window.history.back() })
  else await click(button(sheet, '关闭面板'))
  await expectFocus(actions, 'focus follows the original lower action')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(element.querySelector('.mobile-navigation')).toBeNull()
  expect(editor(element)).toBe(original)
  expect(original.textContent).toBe(draft)
  for (const tool of tools) expect(tool.isConnected).toBe(true)
  expect(f.submit).not.toHaveBeenCalled()
  expect(f.signalAgent).not.toHaveBeenCalled()
  expect(f.client.ensureAgentContinuity).not.toHaveBeenCalled()
}, 15000)

it('returns from Goal work to the actual lower action, and keeps the same editor across split layout', async () => {
  const { f, element, header, dock, original } = await open()
  await paste(element, draft)
  const actions = button(dock, '当前对话操作')
  await click(actions)
  const sheet = await waitForElement(document.body, '.mobile-sheet--agent')
  await act(async () => { button(sheet, '目标与结果').click(); await import('../src/navigation/MobileGoalWork') })
  await waitForElement(element, '.mobile-goal-panel:not([hidden]) .mobile-goal-work')
  await click(button(header, '返回对话'))
  await expectFocus(actions, 'focus follows the original lower action')
  const historyReads = f.readHistory.mock.calls.length
  await resize(844)
  await waitForElement(element, '.mobile-focus-pane .mobile-focus-facet')
  expect(element.querySelector(shortcuts)).toBeNull()
  expect(button(header, '当前对话操作').isConnected).toBe(true)
  await resize(320)
  expect(element.querySelector(shortcuts)).not.toBeNull()
  expect(editor(element)).toBe(original)
  expect(original.textContent).toBe(draft)
  expect(f.readHistory).toHaveBeenCalledTimes(historyReads)
  expect(f.submit).not.toHaveBeenCalled()
})

it('restores focus to the header action if a rotation removed the original lower button', async () => {
  const { element, header, dock, original } = await open()
  const lower = button(dock, '当前对话操作')
  const upper = button(header, '当前对话操作')
  await click(lower)
  const sheet = await waitForElement(document.body, '.mobile-sheet--agent')
  await resize(844)
  expect(lower.isConnected).toBe(false)
  await click(button(sheet, '关闭面板'))
  await expectFocus(upper, 'header receives focus after rotation')
  expect(editor(element)).toBe(original)
})

it.each([['focus', 'Focus'], ['topics', 'Topics'], ['space', 'Space'], ['mote', 'Threads']] as const)(
  'leaves only one layer and keeps the %s origin and draft', async (primary, destination) => {
    const { f, owner, element, header, dock, original } = await open(primary)
    const back = button(dock, '返回 ' + destination)
    expect(back).not.toBe(button(header, '返回 ' + destination))
    await paste(element, draft)
    await click(back)
    const navigation = await waitForElement(element, '.mobile-navigation')
    expect([...navigation.querySelectorAll('button')].map(item => item.getAttribute('aria-label'))).toEqual(['Goals', 'Topics', 'Mote', 'Focus', 'Space'])
    expect(navigation.querySelector('[aria-current="page"]')?.getAttribute('data-workface')).toBe(primary)
    if (primary === 'mote') {
      expect(owner.snapshot().record.presentation?.showSession, 'return to Threads keeps the Mote open').toBe(true)
      await waitForElement(element, '.mobile-mote-threads')
      expect(owner.snapshot().record.presentation?.moteView).toMatchObject({ section: 'threads', detail: false })
    }
    expect(element.querySelector(shortcuts)).toBeNull()
    expect(editor(element)).toBe(original)
    expect(original.textContent).toBe(draft)
    expect(f.submit).not.toHaveBeenCalled()
    expect(f.respond).not.toHaveBeenCalled()
    expect(f.signalAgent).not.toHaveBeenCalled()
    expect(f.client.ensureAgentContinuity).not.toHaveBeenCalled()
  })
