// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { MoteGroupSummary } from '@agentmux/core/mote/group'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { DESKTOP_FRAGMENT_KEYS } from '../src/renderer/src/lib/desktop-user-fragments'
import { MOTE_INBOX_PIN_SCOPE, moteInboxKey } from '../src/renderer/src/lib/mote-inbox-organization'
import { initializeMoteFloatingPreferences, requestPmoTeamsTopicFloatingOpen } from '../src/renderer/src/lib/pmo-teams-topic-floating'
import { createMoteApp, moteClick, settleMoteApp, type MoteAppFixture } from './fixtures/mote-app'
import { customMoteId, defaultTab, moteTopics } from './fixtures/mote-workface'

const group: MoteGroupSummary = { id: customMoteId, name: '项目评审群', revision: 1, members: [],
  avatarMoteIds: [], announcement: null, topic: null, lastMessage: null }
const localKey = moteInboxKey({ kind: 'mote', topicId: customMoteId })
const groupKey = moteInboxKey({ kind: 'group', groupId: group.id })
let app: MoteAppFixture
beforeEach(() => {
  app = createMoteApp()
  const call = async (method: string) => {
    if (method === 'space.mote.group.list') return { groups: [group], nextBeforeSequence: null }
    if (method === 'space.mote.group.inspect') return { group, messages: [], nextBeforeSequence: null, viewerId: 'fixture-user' }
    return { threads: [], nextBeforeSequence: null }
  }
  vi.spyOn(api.moteGroup, 'call').mockImplementation(call as typeof api.moteGroup.call)
  useAppStore.setState({ pinnedItems: {} })
})
afterEach(async () => {
  await app.dispose()
  await initializeMoteFloatingPreferences()
})
const button = (label: string, root: ParentNode = document) => [...root.querySelectorAll<HTMLButtonElement>('button')]
  .find(node => node.getAttribute('aria-label') === label || node.textContent?.trim() === label)!
const items = (key: string) => [...app.panel().querySelectorAll<HTMLElement>('[data-mote-inbox-item]')].filter(node => node.dataset.moteInboxItem === key)
function item(key: string) {
  const matching = items(key)
  expect(matching).toHaveLength(1)
  return matching[0]!
}
const choice = (key: string) => item(key).querySelector<HTMLButtonElement>('.mote-chooser__choice')!
const dialog = () => document.querySelector<HTMLElement>('.mote-inbox-organizer')!

async function menu(key: string, label: string) {
  const row = choice(key)
  await act(async () => {
    row.focus()
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))
  })
  await selectMenuItem(label)
}
async function selectMenuItem(label: string, role = 'menuitem') {
  const entry = await vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>(`[role="${role}"]`)].find(node => node.textContent?.trim() === label)
    expect(found).toBeDefined()
    return found!
  })
  await moteClick(entry)
  return entry
}
async function nameGroup(value: string, commitLabel: string) {
  await vi.waitFor(() => expect(dialog()).toBeTruthy())
  const input = dialog().querySelector<HTMLInputElement>('input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await moteClick(button(commitLabel, dialog()))
}
async function createGroupFor(key: string, name: string) {
  await menu(key, '移到分组')
  await selectMenuItem('新建分组…')
  await nameGroup(name, '创建并移动')
}
const groupMenu = (name: string) => moteClick(button('分组操作 ' + name, app.panel()))
async function open() {
  await initializeMoteFloatingPreferences()
  await app.mount()
  await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTabId: defaultTab.id }))
  await vi.waitFor(() => expect(choice(groupKey)).toBeTruthy())
}

it('organizes original group and Mote rows from their real menus while keeping work and drafts', async () => {
  await open()
  const original = useAppStore.getState(), localRow = item(localKey), groupRow = item(groupKey)
  await createGroupFor(localKey, '研究事项')
  const section = button('研究事项', app.panel())
  const count = () => section.querySelector('small')?.textContent
  expect(count()).toBe('1')
  expect(item(localKey)).toBe(localRow)
  expect(item(localKey).dataset.moteInboxParent).toBe(section.dataset.moteInboxGroup)
  await menu(groupKey, '移到分组')
  expect(document.querySelector('[role="menuitemradio"][aria-checked="true"]')?.textContent).toBe('未分组')
  expect(dialog()).toBeNull()
  await selectMenuItem('研究事项', 'menuitemradio')
  expect(count()).toBe('2')
  expect(section.getAttribute('aria-description')).toBe('2 个会话')
  expect(item(groupKey)).toBe(groupRow)
  expect(item(groupKey).dataset.moteInboxParent).toBe(section.dataset.moteInboxGroup)

  await menu(groupKey, '组内置顶')
  expect(item(groupKey).nextElementSibling).toBe(item(localKey))
  expect(item(groupKey).dataset.moteInboxGroupPin).toBe('true')

  await menu(groupKey, '置顶')
  expect(item(groupKey).dataset.moteInboxPlaced).toBe('pinned')
  expect(count()).toBe('1')
  await moteClick(section)
  expect(item(localKey).hidden).toBe(true)
  expect(item(groupKey).hidden).toBe(false)
  expect(useAppStore.getState().pinnedItems[SCRATCH_WORKSPACE_ID]).toBeUndefined()
  expect(useAppStore.getState().pinnedItems[MOTE_INBOX_PIN_SCOPE]).toEqual([groupKey])
  await menu(groupKey, '取消置顶')
  expect(count()).toBe('2')
  expect(item(groupKey).hidden).toBe(true)
  expect(item(groupKey).dataset.moteInboxParent).toBe(section.dataset.moteInboxGroup)
  expect(item(groupKey).dataset.moteInboxGroupPin).toBe('true')
  await moteClick(section)
  expect(item(groupKey).nextElementSibling).toBe(item(localKey))
  await menu(localKey, '置顶')
  expect(useAppStore.getState().pinnedItems[SCRATCH_WORKSPACE_ID]).toEqual([customMoteId])
  expect(item(localKey).dataset.moteInboxPlaced).toBe('pinned')
  expect(item(groupKey).dataset.moteInboxPlaced).toBe('group')
  expect(choice(localKey).getAttribute('aria-label')).toContain(moteTopics.find(topic => topic.id === customMoteId)!.title)

  await createGroupFor(groupKey, '另外一组')
  expect(item(groupKey).dataset.moteInboxGroupPin).toBeUndefined()
  await menu(groupKey, '移到分组')
  expect(document.querySelector('[role="menuitemradio"][aria-checked="true"]')?.textContent).toBe('另外一组')
  await selectMenuItem('研究事项', 'menuitemradio')
  expect(item(groupKey).dataset.moteInboxGroupPin).toBeUndefined()
  await menu(groupKey, '移到分组')
  await selectMenuItem('未分组', 'menuitemradio')
  expect(item(groupKey).dataset.moteInboxPlaced).toBe('ungrouped')

  expect(useAppStore.getState().tabs).toBe(original.tabs)
  expect(useAppStore.getState().sessions).toBe(original.sessions)
  expect(useAppStore.getState().agentComposerDrafts).toBe(original.agentComposerDrafts)
  expect(app.launch).not.toHaveBeenCalled()
  expect(app.stop).not.toHaveBeenCalled()
  expect(app.send).not.toHaveBeenCalled()
})

it('renames and colors the exact group, restores it and removes only the group preference', async () => {
  await open()
  await moteClick(button('新建分组', app.panel()))
  await nameGroup('稍后阅读', '创建分组')
  await menu(localKey, '移到分组')
  await selectMenuItem('稍后阅读', 'menuitemradio')
  await menu(localKey, '组内置顶')
  await moteClick(button('稍后阅读', app.panel()))
  await menu(groupKey, '置顶')
  const groupId = button('稍后阅读', app.panel()).dataset.moteInboxGroup
  await groupMenu('稍后阅读'); await selectMenuItem('重命名…')
  await nameGroup('资料整理', '保存名称')
  expect(button('资料整理', app.panel()).dataset.moteInboxGroup).toBe(groupId)
  expect(document.activeElement).toBe(button('分组操作 资料整理', app.panel()))
  await groupMenu('资料整理'); await selectMenuItem('分组颜色')
  expect(document.querySelector('[role="menuitemradio"][aria-checked="true"]')?.textContent).toBe('默认')
  await selectMenuItem('紫色', 'menuitemradio')
  expect(button('资料整理', app.panel()).querySelector('[data-mote-inbox-tint="violet"]')).not.toBeNull()
  await menu(groupKey, '移到分组')
  expect([...document.querySelectorAll('[role="menuitemradio"]')].find(node => node.textContent?.trim() === '资料整理')?.querySelector('[data-mote-inbox-tint="violet"]')).not.toBeNull()
  await selectMenuItem('未分组', 'menuitemradio')
  const saved = JSON.parse(localStorage.getItem(DESKTOP_FRAGMENT_KEYS.moteFloating)!)
  expect(saved.inboxGroups).toMatchObject({ groups: [{ id: groupId, name: '资料整理', color: 'violet', collapsed: true, pinned: [localKey] }],
    membership: { [localKey]: saved.inboxGroups.groups[0].id } })
  const persistedPins = useAppStore.persist.getOptions().partialize!(useAppStore.getState()).pinnedItems
  expect(persistedPins?.[MOTE_INBOX_PIN_SCOPE]).toEqual([groupKey])
  await act(async () => {
    localStorage.removeItem(DESKTOP_FRAGMENT_KEYS.moteFloating)
    await initializeMoteFloatingPreferences()
    localStorage.setItem(DESKTOP_FRAGMENT_KEYS.moteFloating, JSON.stringify(saved))
    await initializeMoteFloatingPreferences()
  })
  await app.remount()
  await settleMoteApp()
  expect(button('资料整理', app.panel()).getAttribute('aria-expanded')).toBe('false')
  expect(button('资料整理', app.panel()).querySelector('[data-mote-inbox-tint="violet"]')).not.toBeNull()
  expect(item(localKey).hidden).toBe(true)
  expect(item(localKey).dataset.moteInboxGroupPin).toBe('true')
  expect(item(groupKey).dataset.moteInboxPlaced).toBe('pinned')

  await groupMenu('资料整理'); await selectMenuItem('分组颜色'); await selectMenuItem('默认', 'menuitemradio')
  expect(button('资料整理', app.panel()).querySelector('[data-mote-inbox-tint="default"]')).not.toBeNull()
  await groupMenu('资料整理'); await selectMenuItem('移除分组')
  expect(button('资料整理', app.panel())).toBeUndefined()
  expect(item(localKey).hidden).toBe(false)
  expect(item(localKey).dataset.moteInboxPlaced).toBe('ungrouped')
  expect(item(groupKey).dataset.moteInboxPlaced).toBe('pinned')
})
