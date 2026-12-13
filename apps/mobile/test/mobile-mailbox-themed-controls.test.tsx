import { fixtureEpoch as _reshape_fixtureEpoch } from '../../../test/fixture-values.mjs'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GRAPHITE_THEME, mountThemeRuntime, previewTheme } from '@agentmux/client-ui/theme'
import { semanticIconHref } from '@agentmux/client-ui/icons'
import { MobileMailbox } from '../src/conversation/MobileMailbox'
import { createBrowserPlatform } from '../src/platform/browser'
import { click, mount, mounted, session } from './conversation-fixture'
let cleanup: () => void
beforeEach(() => {
  cleanup = mountThemeRuntime(window)
})
afterEach(async () => {
  await act(async () => {
    for (const view of mounted.splice(0)) {
      view.root.unmount()
      view.element.remove()
    }
  })
  cleanup()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})
it('the original phone mailbox applies distinct semantic controls and state masks without changing observations or actions', async () => {
  const original = session(),
    refresh = vi.fn(),
    terminal = vi.fn(),
    overlay = document.createElement('div')
  document.body.append(overlay)
  const platform = createBrowserPlatform({ overlayContainer: () => overlay }),
    props = {
      session: original,
      connected: true,
      messages: [],
      platform,
      describeSpeaker: () => undefined,
      refresh,
      terminal,
      historyScope: JSON.stringify([original.hostId, original.agentSessionId]),
      readHistory: vi.fn(async () => ({
        messages: [],
        nextCursor: null,
        sourceHostId: original.hostId
      })),
      onHistoryFill: vi.fn(async () => undefined),
      onHistoryCopy: vi.fn(async () => true)
    }
  const view = await mount(<MobileMailbox {...props} />),
    trigger = view.element.querySelector<HTMLButtonElement>('.mobile-message-tools__trigger')!,
    state = trigger.querySelector<HTMLElement>('.mobile-mailbox-presence')!
  expect(trigger.querySelector('use')?.getAttribute('href')).toBe(
    semanticIconHref('object.mailbox')
  )
  expect(trigger.getAttribute('aria-label')).toBe('输入历史与通信记录 · 状态未知')
  expect(state.dataset.state).toBe('unknown')
  expect(state.querySelector('svg')?.getAttribute('width')).toBe('12')
  expect(state.querySelector('use')?.getAttribute('href')).toBe(
    semanticIconHref('status.presence-unknown')
  )
  for (const [left, right] of [
    ['working', 'done'],
    ['unknown', 'disconnected']
  ]) {
    const first = document.getElementById(`agentmux-icon-status.presence-${left}`)
    const second = document.getElementById(`agentmux-icon-status.presence-${right}`)
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    expect(first!.innerHTML).not.toBe(second!.innerHTML)
  }
  for (const [value, label] of [
    ['neutral', '状态未知'],
    ['working', '执行中'],
    ['running', '状态未确认'],
    ['starting', '启动中'],
    ['waiting', '等待输入'],
    ['blocked', '需要处理'],
    ['error', '出错'],
    ['done', '已完成'],
    ['exited', '已结束'],
    ['disconnected', '状态未知']
  ] as const) {
    original.semanticStatus = {
      state: value,
      source: 'run-process',
      observedAt: _reshape_fixtureEpoch(0, 0, 1)
    }
    await view.render(<MobileMailbox {...props} />)
    expect(trigger.querySelector('.mobile-mailbox-presence')).toBe(state)
    expect(state.dataset.state).toBe(value)
    expect(trigger.getAttribute('aria-label')).toBe(`输入历史与通信记录 · ${label}`)
    expect(state.querySelector('use')?.getAttribute('href')).toBe(
      semanticIconHref(`status.presence-${value}`)
    )
  }
  original.semanticStatus = {
    state: 'waiting',
    source: 'native-hook',
    observedAt: _reshape_fixtureEpoch(0, 0, 1)
  }
  await view.render(<MobileMailbox {...props} />)
  const originalStatus = original.semanticStatus
  const custom = structuredClone(GRAPHITE_THEME)
  custom.id = 'custom.phone-mailbox'
  custom.name = 'Phone mailbox'
  custom.icons = {
    'object.mailbox': { kind: 'glyph', glyph: 'inbox' },
    'action.close': { kind: 'glyph', glyph: 'circle-x' },
    'action.refresh': { kind: 'glyph', glyph: 'rotate-ccw' },
    'object.terminal': { kind: 'glyph', glyph: 'terminal' },
    'status.presence-waiting': {
      kind: 'paths',
      paths: [{ d: 'M12 3L21 20H3Z', fill: 'currentColor' }]
    }
  }
  await act(async () => {
    expect(previewTheme(custom).applied).toBe(true)
  })
  expect(view.element.querySelector('.mobile-message-tools__trigger')).toBe(trigger)
  expect(state.dataset.state).toBe('waiting')
  expect(
    document
      .getElementById('agentmux-icon-status.presence-waiting')
      ?.querySelector('path')
      ?.getAttribute('d')
  ).toBe('M12 3L21 20H3Z')
  expect(original.semanticStatus).toBe(originalStatus)
  await click(trigger)
  const close = overlay.querySelector('[aria-label="关闭通信记录"]')!,
    buttons = [...overlay.querySelectorAll('button')]
  expect(close.querySelector('use')?.getAttribute('href')).toBe(semanticIconHref('action.close'))
  const refreshButton = buttons.find((n) => n.textContent?.includes('刷新消息'))!,
    terminalButton = buttons.find((n) => n.textContent?.includes('查看 Terminal'))!
  expect(refreshButton.querySelector('use')?.getAttribute('href')).toBe(
    semanticIconHref('action.refresh')
  )
  expect(terminalButton.querySelector('use')?.getAttribute('href')).toBe(
    semanticIconHref('object.terminal')
  )
  await click(refreshButton)
  expect(refresh).toHaveBeenCalledExactlyOnceWith()
  expect(overlay.querySelector('[role=dialog]')).not.toBeNull()
  await click(close)
  expect(overlay.querySelector('[role=dialog]')).toBeNull()
  await click(trigger)
  await click(
    [...overlay.querySelectorAll('button')].find((n) => n.textContent?.includes('查看 Terminal'))!
  )
  expect(terminal).toHaveBeenCalledExactlyOnceWith()
  expect(overlay.querySelector('[role=dialog]')).toBeNull()
  expect(original.semanticStatus).toBe(originalStatus)
  await view.render(<MobileMailbox {...props} connected={false} />)
  expect(trigger.getAttribute('aria-label')).toBe('输入历史与通信记录 · 连接中断 · 最近状态保留')
  expect(state.dataset.state).toBe('disconnected')
  expect(state.querySelector('use')?.getAttribute('href')).toBe(
    semanticIconHref('status.presence-disconnected')
  )
  expect(original.semanticStatus).toBe(originalStatus)
  original.semanticStatus = {
    state: 'working',
    source: 'native-hook',
    observedAt: _reshape_fixtureEpoch(0, 0, 1)
  }
  original.pendingInteraction = {
    request: {
      kind: 'permission',
      id: 'retained-request',
      agentSessionId: original.agentSessionId,
      title: 'Original request',
      evidence: { source: 'native-hook', observedAt: 1, run: original.run },
      permissionHook: { receiptId: 'retained-request' },
      options: []
    }
  }
  const before = structuredClone(original)
  await view.render(<MobileMailbox {...props} />)
  expect(trigger.getAttribute('aria-label')).toBe('输入历史与通信记录 · 需要回应')
  expect(state.dataset.state).toBe('waiting')
  expect(state.querySelector('use')?.getAttribute('href')).toBe(
    semanticIconHref('status.presence-waiting')
  )
  await view.render(<MobileMailbox {...props} connected={false} />)
  expect(state.dataset.state).toBe('disconnected')
  expect(trigger.getAttribute('aria-label')).toContain('连接中断')
  expect(original).toEqual(before)
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(terminal).toHaveBeenCalledTimes(1)
})
