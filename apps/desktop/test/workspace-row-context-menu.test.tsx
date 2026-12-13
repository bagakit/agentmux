const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
import { describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true)
})
// 组件顶层 import 了 store 与 api；本组测试只碰纯函数与源码文本，给它们最小桩以免拉起整套运行时。
vi.mock('../src/renderer/src/store.js', () => ({
  useAppStore: Object.assign((selector: (state: unknown) => unknown) => selector({}), { getState: () => ({}) })
}))
vi.mock('../src/renderer/src/lib/api.js', () => ({ api: { files: { reveal: vi.fn() } } }))

import {
  createWorkspaceRowMenuModel,
  type WorkspaceRowMenuEntry
} from '../src/renderer/src/components/WorkspaceRowContextMenu.js'

// DOM 和剪贴板转发由 topic-object-menu.test.tsx 打开两个真实菜单验证。
/** 一次给全字段的桩，用例只覆盖它关心的那几个。 */
function modelFor(overrides: Partial<Parameters<typeof createWorkspaceRowMenuModel>[0]> = {}) {
  return createWorkspaceRowMenuModel({
    path: _hygiene_fixturePath("repo"),
    branch: null,
    isLocal: true,
    revealLabel: 'Reveal in Finder',
    removable: true,
    copyText: vi.fn(),
    reveal: vi.fn(),
    openTerminal: vi.fn(),
    remove: vi.fn(),
    ...overrides
  })
}

function actionIds(entries: readonly WorkspaceRowMenuEntry[]): string[] {
  return entries.filter((entry) => entry.kind === 'action').map((entry) => (entry.kind === 'action' ? entry.action.id : ''))
}

describe('每一项的 gating——该出现时出现', () => {
  it('本机、有分支、可移除的项目行：五项俱全，移除前恰好一道分隔线', () => {
    const entries = modelFor({ branch: 'feature/x', isLocal: true, removable: true }).entries
    expect(actionIds(entries)).toEqual(['copy-path', 'copy-branch', 'reveal', 'open-terminal', 'remove'])
    const separators = entries.filter((entry) => entry.kind === 'separator')
    expect(separators).toHaveLength(1)
    // 分隔线两侧都得有东西：贴顶或悬底的线是噪音。
    const at = entries.findIndex((entry) => entry.kind === 'separator')
    expect(at).toBeGreaterThan(0)
    expect(at).toBeLessThan(entries.length - 1)
    // 移除紧跟在分隔线后。
    expect(entries[at + 1]).toEqual({ kind: 'action', action: expect.objectContaining({ id: 'remove' }) })
  })
})

describe('每一项的 gating——不该出现时不出现', () => {
  it('无分支：不画复制分支名', () => {
    // 一个聚合多个 worktree 的 folder 项目没有单一分支——这一项必须缺席，而不是给个复制空串的假按钮。
    expect(actionIds(modelFor({ branch: null }).entries)).not.toContain('copy-branch')
  })

  it('远端主机：不画 reveal 与 open-terminal（两条都只对本机成立）', () => {
    const ids = actionIds(modelFor({ isLocal: false, branch: 'b' }).entries)
    expect(ids).not.toContain('reveal')
    expect(ids).not.toContain('open-terminal')
    // 但复制路径 / 复制分支名与主机无关，仍在。
    expect(ids).toContain('copy-path')
    expect(ids).toContain('copy-branch')
  })

  it('不可移除的行（Scratch）：不画移除，也就没有那道分隔线', () => {
    const entries = modelFor({ removable: false }).entries
    // 钉整份动作清单而不是「remove 不在里面」：`not.toContain` 与下面那条 `some(...)===false`
    // 都对空 entries 恒成立，于是菜单整个画不出来时这条照样绿——而那比多一项严重得多。
    // （`modelFor` 的默认就是 branch:null + isLocal，所以基线里本来就没有 copy-branch。）
    expect(actionIds(entries)).toEqual(['copy-path', 'reveal', 'open-terminal'])
    expect(entries.some((entry) => entry.kind === 'separator')).toBe(false)
  })

  it('Scratch 的极小形态：本机、无分支、不可移除——只剩复制路径 + reveal + 终端，无分隔线', () => {
    const entries = modelFor({ branch: null, isLocal: true, removable: false }).entries
    expect(actionIds(entries)).toEqual(['copy-path', 'reveal', 'open-terminal'])
    expect(entries.some((entry) => entry.kind === 'separator')).toBe(false)
  })
})

describe('每一项点下去真的调到它那一路（不是壳）', () => {
  it('copy-path 复制 path、copy-branch 复制 branch，各调各的、内容各异', () => {
    const copyText = vi.fn()
    const model = createWorkspaceRowMenuModel({
      path: _hygiene_fixturePath("w/repo"),
      branch: 'feature/x',
      isLocal: true,
      revealLabel: 'Reveal in Finder',
      removable: true,
      copyText,
      reveal: vi.fn(),
      openTerminal: vi.fn(),
      remove: vi.fn()
    })
    const byId = new Map(
      model.entries.filter((e) => e.kind === 'action').map(e => [e.action.id, e.action] as const)
    )
    byId.get('copy-path')!.onSelect()
    expect(copyText).toHaveBeenLastCalledWith(_hygiene_fixturePath("w/repo"))
    byId.get('copy-branch')!.onSelect()
    expect(copyText).toHaveBeenLastCalledWith('feature/x')
    // 复制路径与复制分支名绝不能互为别名：把两项的 onSelect 搞反，上面两条各自锚死的字面量必红。
    expect(copyText).toHaveBeenCalledTimes(2)
  })

  it('reveal / open-terminal / remove 各自触发自己的回调', () => {
    const reveal = vi.fn()
    const openTerminal = vi.fn()
    const remove = vi.fn()
    const model = modelFor({ branch: 'b', reveal, openTerminal, remove })
    const byId = new Map(
      model.entries.filter((e) => e.kind === 'action').map(e => [e.action.id, e.action] as const)
    )
    byId.get('reveal')!.onSelect()
    byId.get('open-terminal')!.onSelect()
    byId.get('remove')!.onSelect()
    expect(reveal).toHaveBeenCalledTimes(1)
    expect(openTerminal).toHaveBeenCalledTimes(1)
    expect(remove).toHaveBeenCalledTimes(1)
    // 各调各的，没有串线。
    expect(reveal).not.toBe(openTerminal)
  })

  it('reveal 用的是传入的平台文案（Finder / File Explorer / File Manager 那一套）', () => {
    const model = modelFor({ revealLabel: 'Reveal in File Explorer' })
    const reveal = model.entries.find((e) => e.kind === 'action' && e.action.id === 'reveal')
    expect(reveal?.kind === 'action' ? reveal.action.label : '').toBe('Reveal in File Explorer')
  })
})
