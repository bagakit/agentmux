import { describe, expect, it } from 'vitest'
import {
  assertEarlyExitGuards,
  earlyExitConditionsBefore,
  findCallsToIdentifier,
  findCallsToMember,
  parseTsx,
  pickCallByArgument,
  readAndParse
} from './helpers/effect-reachability.js'

/**
 * Guard registration calls inside the attach effect against an early exit.
 * The mounted tests exercise visibility, geometry and attachment behavior.
 */

const sourcePath = new URL('../src/renderer/src/components/TerminalView.tsx', import.meta.url).pathname

// attach effect 里唯一合法的顶层早退。这些接线都排在它之后，故各自的早退守护集合都应恰好是这一项。
const ATTACH_EARLY_EXITS = ['!root']

/** 每条 it 都重新解析一份，互不污染。 */
const load = () => readAndParse(sourcePath).sourceFile

describe('attach effect 的关键接线都可达（在 effect 体内 if (!root) return 之后、之前无别的早退）', () => {
  it('registerLinkProvider：文件路径 link provider 被注册（丢了则终端里的路径不再可点、点击不开编辑器）', () => {
    // 变异实测存活（本任务 MUTATION B）：把 `terminal.registerLinkProvider({...})` 换成一个忽略实参、
    // 返回 `{ dispose(){} }` 的壳，cleanup 里的 `pathLinks.dispose()` 照旧编译，scoped 套件全绿。
    const calls = findCallsToMember(load(), 'registerLinkProvider')
    expect(calls, 'terminal.registerLinkProvider(...) 应恰有一处').toHaveLength(1)
    assertEarlyExitGuards(calls[0]!, ATTACH_EARLY_EXITS, 'TerminalView attach: 文件路径 link provider')
  })

  // WebGL now belongs to visibility within the attachment. Its guards and context-loss cleanup
  // are exercised by the mounted terminal-webgl-visibility test, rather than this attach scan.

  it('acquireTerminalResourceOwners：addon / listener 泄漏账本被登记（丢了则泄漏检测启动期失明）', () => {
    // 变异实测存活（本任务 MUTATION C）：换成返回 no-op release 的壳，cleanup 里 releaseResourceOwners()
    // 照旧编译。这条守的是**可观测性接线本身**——泄漏账没登记，addon/listener 少释放一条也没人报。
    const calls = findCallsToIdentifier(load(), 'acquireTerminalResourceOwners')
    expect(calls, 'acquireTerminalResourceOwners(...) 应恰有一处调用').toHaveLength(1)
    assertEarlyExitGuards(calls[0]!, ATTACH_EARLY_EXITS, 'TerminalView attach: 资源泄漏账本')
  })

  it('首帧渲染后同步视口', () => {
    const label = 'TerminalView attach: 首帧后视口观测'
    const call = pickCallByArgument(findCallsToMember(load(), 'onRender'), 'viewport.observeViewport()', label)
    assertEarlyExitGuards(call, ATTACH_EARLY_EXITS, label)
  })

  it('onSelectionChange：选区变化订阅被接（丢了则 hasSelection 永不更新、右键菜单 Copy 永远灰）', () => {
    // `terminal.onSelectionChange(() => { ...; setHasSelection(text.length > 0) })` 是「用户用鼠标选了字
    // → Copy 可用」的唯一驱动。删掉它，选了字菜单里的复制也点不动。
    const calls = findCallsToMember(load(), 'onSelectionChange')
    expect(calls, 'terminal.onSelectionChange(...) 应恰有一处').toHaveLength(1)
    assertEarlyExitGuards(calls[0]!, ATTACH_EARLY_EXITS, 'TerminalView attach: 选区变化订阅')
  })

  // ─────────────────────────────────────────────────────────────────────────────────────────────
  // 守卫的守卫：不碰真文件，用硬编码 fixture 证明「早退守护恰好 ['!root']」这条判据对每种变异各自独立
  // 变红，且干净形状（ALLOW 侧）必过——即它既不恒真、也不误伤 attach effect 本来就有的那句 if (!root)。
  // ─────────────────────────────────────────────────────────────────────────────────────────────

  const parse = (src: string) => parseTsx('fixture.tsx', src)

  // 与 attach effect 同形的最小 fixture：顶层一句合法守护 if (!root) return，其后是那句接线调用。
  const CLEAN = [
    'const C = () => {',
    '  useEffect(() => {',
    '    if (!root) return',
    '    const pathLinks = terminal.registerLinkProvider(spec)',
    '    return () => pathLinks.dispose()',
    '  }, [deps])',
    '}'
  ].join('\n')

  const firstMemberCall = (src: string, prop: string) => findCallsToMember(parse(src), prop)[0]!

  it('ALLOW 侧：干净形状（if (!root) return 在上、调用在下）通过——判据不误伤那句合法守护', () => {
    // 合法的根节点守护应当通过，产品接线才能用同一判据。
    expect(earlyExitConditionsBefore(firstMemberCall(CLEAN, 'registerLinkProvider'))).toEqual(['!root'])
    expect(() =>
      assertEarlyExitGuards(firstMemberCall(CLEAN, 'registerLinkProvider'), ['!root'], 'fixture')
    ).not.toThrow()
  })

  it('DENY 侧：在合法守护之上另插一句早退（保留收窄）→ 守护集合多一项 → 红', () => {
    // 这正是「数出口 + 判极性」守卫的盲点：`if (id) return` 语义恒真但语法有条件，删调用之外还能这样
    // 让它不可达。`id` 是非空串时这是一次无条件早退，registerLinkProvider 永不执行，而它那行字面量还在。
    const injected = CLEAN.replace(
      '    if (!root) return',
      '    if (id) return\n    if (!root) return'
    )
    expect(injected).not.toBe(CLEAN)
    expect(earlyExitConditionsBefore(firstMemberCall(injected, 'registerLinkProvider')))
      .toEqual(['id', '!root'])
    expect(() =>
      assertEarlyExitGuards(firstMemberCall(injected, 'registerLinkProvider'), ['!root'], 'fixture')
    ).toThrow()
  })

  it('DENY 侧：删掉承重的 if (!root) return → 守护集合变空 → 红', () => {
    // 白名单是 ['!root']；删掉它守护集合变 []，与白名单不等即红。这样这句守护不能被静默删。
    const removed = CLEAN.replace('    if (!root) return\n', '')
    expect(removed).not.toBe(CLEAN)
    expect(() =>
      assertEarlyExitGuards(firstMemberCall(removed, 'registerLinkProvider'), ['!root'], 'fixture')
    ).toThrow()
  })

  it('DENY 侧：调用被删 / 换成不调它的等价壳 → 命中数不为 1 → 主判据的 toHaveLength(1) 红', () => {
    // reviewer 那六次变异的形状：调用消失（或被换成一个自造壳），member 名不再命中。
    const gutted = CLEAN.replace(
      '    const pathLinks = terminal.registerLinkProvider(spec)',
      '    const pathLinks = ((_ignored) => ({ dispose() {} }))(spec)'
    )
    expect(gutted).not.toBe(CLEAN)
    expect(findCallsToMember(parse(gutted), 'registerLinkProvider')).toHaveLength(0)
  })
})
