// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { ClientUiProvider, type ClientUiPlatform } from '@agentmux/client-ui/platform'
import { ConversationReceiptGallery } from '../src/renderer/src/components/ConversationReceiptGallery'

let host: HTMLDivElement, root: Root
const copies: string[] = []
const platform: ClientUiPlatform = { copyText: async text => { copies.push(text); return true }, overlayContainer: () => document.body,
  bindComposerFocus: () => () => {}, renderMessageAvatar: () => null, renderProjectIcon: () => null, renderProjectLabel: () => null, renderIcon: () => null }
const receipt = () => host.querySelector<HTMLElement>('.conversation-send-receipt')!
const mark = () => receipt().querySelector<HTMLButtonElement>('.conversation-receipt-mark')!
const body = () => host.querySelector<HTMLElement>('.log-turn__body')!
async function phase(value: string) { await act(async () => host.querySelector<HTMLButtonElement>(`[data-surface-mode="${value}"]`)!.click()) }
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); copies.length = 0
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root.render(<ClientUiProvider platform={platform}><ConversationReceiptGallery /></ClientUiProvider>))
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

it('the real Gallery stage selector updates one original input without inventing native acceptance', async () => {
  const original = receipt(), originalBody = body()
  expect(original.dataset.receiptConfirmed).toBe('false')
  expect(mark().getAttribute('aria-label')).toContain('等待 Agent 接收')
  await phase('terminal-confirmed')
  expect(receipt()).toBe(original); expect(body()).toBe(originalBody)
  expect(receipt().dataset.receiptConfirmed).toBe('false')
  expect(mark().querySelector(':scope > span')).toBeNull()
  expect(mark().querySelector('[data-semantic-icon="conversation.delivery-unconfirmed"]')).not.toBeNull()
  await act(async () => mark().click())
  expect(receipt().querySelector('[role="dialog"][aria-label="投递状态"]')?.textContent).toContain('已送入终端 · Agent 接收未确认')
  await act(async () => mark().click())
  await phase('admitted')
  expect(body()).toBe(originalBody); expect(receipt().dataset.receiptConfirmed).toBe('true')
  expect(mark().getAttribute('aria-label')).toContain('Agent 已接收')
  expect(host.querySelectorAll('[data-native-record-id]')).toHaveLength(0)
})

it('Gallery preferences keep explicit original reading and exact Copy through stage changes', async () => {
  await phase('terminal-confirmed')
  const originalBody = body()
  expect(originalBody.textContent).toBe('请检查这次改动，并保留原输入与真实回执。')
  await phase('admitted')
  const select = host.querySelector<HTMLSelectElement>('[aria-label="确认后回执呈现"]')!
  await act(async () => { select.value = 'hide'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(body()).toBe(originalBody)
  await act(async () => host.querySelector<HTMLInputElement>('.receipt-gallery__preferences input')!.click())
  expect(select.disabled).toBe(true); expect(originalBody.isConnected).toBe(true)
  await act(async () => originalBody.closest('.log-turn')!.querySelector<HTMLButtonElement>('button[aria-label="Copy message"]')!.click())
  expect(copies).toEqual(['请检查这次改动，并保留原输入与真实回执。'])
})

it('shows one merged bubble and its original receive record through the check in the Gallery', async () => {
  await phase('merged')
  expect(host.querySelectorAll('.log-turn')).toHaveLength(1)
  expect(host.querySelector('[data-original-contribution], .conversation-original-json, .conversation-send-receipt__summary')).toBeNull()
  expect(mark()).not.toBeNull()
  await act(async () => mark().click())
  await act(async () => receipt().querySelector<HTMLButtonElement>('.conversation-receipt-panel__original')!.click())
  const panel = receipt().querySelector('[role="dialog"][aria-label="记录详情"]')!
  expect(panel.textContent).toContain('gallery-accepted')
  expect(panel.textContent).toContain('gallery-native-original')
  expect(host.querySelectorAll('.log-turn')).toHaveLength(1)
})
