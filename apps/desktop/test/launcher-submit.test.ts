import { describe, expect, it } from 'vitest'
import { launcherCanLaunch, launcherSubmitShortcut } from '../src/renderer/src/lib/launcher-submit.js'
import { SHORTCUT_BINDINGS, type ShortcutEvent } from '../src/renderer/src/lib/shortcut-registry.js'

function event(overrides: Partial<ShortcutEvent>): ShortcutEvent {
  return { key: 'a', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...overrides }
}

const READY = { hasWorkspace: true, busy: false, selectedExecutor: { detection: { state: 'ready' as const } } }

it('requires an eligible target and an idle Launcher for the exact selection', () => {
  expect(launcherCanLaunch(READY)).toBe(true)
  expect(launcherCanLaunch({ ...READY, hasWorkspace: false })).toBe(false)
  expect(launcherCanLaunch({ ...READY, busy: true })).toBe(false)
  expect(launcherCanLaunch({ ...READY, selectedExecutor: undefined })).toBe(false)
  expect(launcherCanLaunch({ ...READY, selectedExecutor: { detection: { state: 'missing' } } })).toBe(false)
})

it('preserves launch when detection has not completed or failed to observe the command', () => {
  expect(launcherCanLaunch({ ...READY, selectedExecutor: {} })).toBe(true)
  for (const state of ['error', 'idle', 'checking'] as const)
    expect(launcherCanLaunch({ ...READY, selectedExecutor: { detection: { state } } })).toBe(true)
})

describe('launcherSubmitShortcut', () => {
  it('Cmd+Enter（mac）/ Ctrl+Enter（其他）发车', () => {
    expect(launcherSubmitShortcut(event({ key: 'Enter', metaKey: true }), true)).toBe(true)
    expect(launcherSubmitShortcut(event({ key: 'Enter', ctrlKey: true }), false)).toBe(true)
  })

  it('裸 Enter 绝不发车——prompt 是 rows=4 的多行框，换行是它的主要用途', () => {
    // 承重设计决定，不是实现细节：把 `launcher.submit` 的 primary 改成 false（或壳里改成判裸 Enter）
    // 会让用户再也没法在 prompt 里换行。
    expect(launcherSubmitShortcut(event({ key: 'Enter' }), true)).toBe(false)
    expect(launcherSubmitShortcut(event({ key: 'Enter' }), false)).toBe(false)
  })

  it('Shift+Enter 也不发车：那是「换行」的常规拼法，且终端 scope 已经这么用了', () => {
    expect(launcherSubmitShortcut(event({ key: 'Enter', shiftKey: true }), true)).toBe(false)
    expect(launcherSubmitShortcut(event({ key: 'Enter', metaKey: true, shiftKey: true }), true)).toBe(false)
  })

  it('别的键一概不是我们的——返回 false，调用方据此不 preventDefault', () => {
    expect(launcherSubmitShortcut(event({ key: 'a' }), true)).toBe(false)
    expect(launcherSubmitShortcut(event({ key: 's', metaKey: true }), true)).toBe(false)
  })

  it('和弦取自注册表那一条，不是这里手抄的第二份', () => {
    // 挡板：注册表里删掉 `launcher.submit` 时，上面那些「发车」断言会红——这条说明它为什么该红，
    // 并且钉住 launcher scope 恰好只有这一条 binding（多出一条就该有人重新想清楚碰撞）。
    const launcherBindings = SHORTCUT_BINDINGS.filter((binding) => binding.scope === 'launcher')
    expect(launcherBindings.map((binding) => binding.id)).toEqual(['launcher.submit'])
    expect(launcherBindings[0]!.gate, 'launcher.submit 必须无 gate：它就是要在 textarea 里按').toBeUndefined()
  })
})
