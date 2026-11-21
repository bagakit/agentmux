import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { allStyles } from './helpers/styles.js'
import {
  DEFAULT_TERMINAL_SEARCH_TOGGLES,
  runTerminalSearch,
  searchTerminalFromSurface,
  toggleTerminalSearch,
  type TerminalSearchToggles
} from '../src/renderer/src/lib/terminal-search.js'

// ---------------------------------------------------------------------------
// 终端搜索的三个开关：区分大小写 / 正则 / 全词。
//
// 能力一直在 addon 里，这个 task 只是把它露出来——所以这里真正会坏的地方**不是判断逻辑，
// 是接线**：三个开关有没有原样送到 xterm 的调用参数上。一个开关的值在半路被写死成
// false，纯逻辑测试照样全绿，用户点了却什么也不变。所以断言直接盯**送到 addon 门口的
// 那个 options 对象**，一个键一条，剪断任一根线都会红。
//
// 另一半是正则开关带进来的崩溃口子：addon 内部是裸的 `RegExp(pattern, 'g')`，用户打
// `\[warn\]` 的中途必然经过 `[` 这种非法模式，抛 SyntaxError，而搜索是从 React 事件处理器
// 里调的、中间没有 error boundary——整个终端会被卸载。
// ---------------------------------------------------------------------------

type FakeAddon = {
  acquire: ReturnType<typeof vi.fn>
  findNext: ReturnType<typeof vi.fn>
  findPrevious: ReturnType<typeof vi.fn>
  release: ReturnType<typeof vi.fn>
}

function fakeAddon(): FakeAddon {
  const matcher = {
    findNext: vi.fn().mockReturnValue(true),
    findPrevious: vi.fn().mockReturnValue(true)
  }
  return {
    ...matcher,
    acquire: vi.fn(() => matcher),
    release: vi.fn()
  }
}

/** 送到 addon 的第二个参数——也就是 xterm 真正看到的搜索条件。 */
function optionsSentTo(addon: FakeAddon, previous = false): Record<string, unknown> {
  const call = previous ? addon.findPrevious.mock.calls[0] : addon.findNext.mock.calls[0]
  expect(call).toBeDefined()
  return call![1] as Record<string, unknown>
}

const ALL_ON: TerminalSearchToggles = { caseSensitive: true, regex: true, wholeWord: true }

describe('三个开关传进搜索调用', () => {
  it('默认三个都关，且默认值不可被就地改坏', () => {
    expect(DEFAULT_TERMINAL_SEARCH_TOGGLES).toEqual({
      caseSensitive: false,
      regex: false,
      wholeWord: false
    })
    // 冻结过：一个共享的默认对象被某处 mutate，会静默污染所有后开的搜索面板。
    expect(Object.isFrozen(DEFAULT_TERMINAL_SEARCH_TOGGLES)).toBe(true)
  })

  // 一个开关一条断言。合成一条 toEqual 也能测出剪断，但红的时候只说"对象不等"；
  // 分开写，红的那一行的名字就直接是断掉的那根线。
  for (const key of ['caseSensitive', 'regex', 'wholeWord'] as const) {
    it(`${key} 开着时以 true 到达 addon`, () => {
      const addon = fakeAddon()
      // 只开这一个，其余保持关闭：这样断言的是**这一根线**，而不是"有某个 true 传过去了"。
      const toggles: TerminalSearchToggles = { ...DEFAULT_TERMINAL_SEARCH_TOGGLES, [key]: true }
      runTerminalSearch(addon, 'needle', toggles, 'next')
      expect(optionsSentTo(addon)[key]).toBe(true)
    })

    it(`${key} 关着时以 false 到达 addon`, () => {
      const addon = fakeAddon()
      runTerminalSearch(addon, 'needle', { ...ALL_ON, [key]: false }, 'next')
      // 必须是显式 false 而不是缺席：addon 对缺席和 false 的处理这里不做假设。
      expect(optionsSentTo(addon)[key]).toBe(false)
    })
  }

  it('查询词原样传过去，不被开关改写', () => {
    const addon = fakeAddon()
    runTerminalSearch(addon, 'ERROR', ALL_ON, 'next')
    expect(addon.findNext.mock.calls[0]![0]).toBe('ERROR')
  })

  it('向前搜走 findPrevious，且关掉 incremental', () => {
    const addon = fakeAddon()
    runTerminalSearch(addon, 'needle', DEFAULT_TERMINAL_SEARCH_TOGGLES, 'previous')
    expect(addon.findNext).not.toHaveBeenCalled()
    // 向前找时增量语义会让光标原地不动——既有行为，这个 task 不改它，但要钉住。
    expect(optionsSentTo(addon, true).incremental).toBe(false)
    expect(optionsSentTo(addon, true).caseSensitive).toBe(false)
  })

  it('向后搜开 incremental', () => {
    const addon = fakeAddon()
    runTerminalSearch(addon, 'needle', DEFAULT_TERMINAL_SEARCH_TOGGLES, 'next')
    expect(optionsSentTo(addon).incremental).toBe(true)
  })

  it('高亮色带跟着一起送，不靠调用方补', () => {
    const addon = fakeAddon()
    runTerminalSearch(addon, 'needle', DEFAULT_TERMINAL_SEARCH_TOGGLES, 'next')
    // 漏掉它，匹配会用 xterm 的默认色画在深色终端底上。
    expect(optionsSentTo(addon).decorations).toMatchObject({ activeMatchBorder: '#ecc16a' })
  })
})

describe('打到一半的正则不能掀掉终端', () => {
  // xterm 的 search addon 内部是 `RegExp(pattern, 'g')`，没有 try。这几个模式是用户
  // 打 `[warn]` / `(a|b)` 途中必然经过的中间态。
  for (const half of ['[', '[wa', '(', '(a|', '*', '\\']) {
    it(`不合法模式 ${JSON.stringify(half)} 不发起搜索，也不抛出去`, () => {
      const addon = fakeAddon()
      // 这里同时钉住"不抛"：抛出去就是终端被卸载。
      const outcome = runTerminalSearch(addon, half, { ...ALL_ON, regex: true }, 'next')
      expect(addon.findNext).not.toHaveBeenCalled()
      expect(addon.findPrevious).not.toHaveBeenCalled()
      expect(outcome.notice).toBeTruthy()
    })
  }

  it('校验的是 addon 真正会编译的那个串——不区分大小写时是小写形态', () => {
    // 第二轮 review 抓到的真漏洞。addon 在不区分大小写时编译的是 `term.toLowerCase()`
    // （`caseSensitive ? term : term.toLowerCase()` 紧接着裸的 `RegExp(_, 'g')`），
    // 于是这一类模式**原样合法、小写后非法**：校验原串就放它过去，然后在 addon 里抛，
    // 整个终端被卸载——而且是在**默认**的不区分大小写模式下。
    for (const pattern of ['[Z-a]', '(?<AB>x)(?<ab>y)', '[A-_]']) {
      // 先钉住前提本身：原样合法、小写非法。前提哪天不成立了，这条要先红。
      expect(() => new RegExp(pattern, 'g')).not.toThrow()
      expect(() => new RegExp(pattern.toLowerCase(), 'g')).toThrow()

      const addon = fakeAddon()
      const outcome = runTerminalSearch(
        addon,
        pattern,
        { caseSensitive: false, regex: true, wholeWord: false },
        'next'
      )
      // 不能发起搜索——发起了就是把 SyntaxError 送进 addon。
      expect(addon.findNext).not.toHaveBeenCalled()
      expect(outcome.notice).toBeTruthy()
    }
  })

  it('同一个模式在区分大小写时是合法的，不该被误挡', () => {
    // 反过来也要成立：开了区分大小写，addon 编译的就是原串，`[Z-a]` 完全能用。
    // 只validate小写形态会把它误挡掉——那是另一个方向的错。
    const addon = fakeAddon()
    const outcome = runTerminalSearch(
      addon,
      '[Z-a]',
      { caseSensitive: true, regex: true, wholeWord: false },
      'next'
    )
    expect(addon.findNext).toHaveBeenCalled()
    expect(outcome).toEqual({})
  })

  it('合不合法以 RegExp 自己为准，不以直觉为准', () => {
    // `a{` 看着像打了一半的量词，但 JS 按 Annex B 的 web 兼容规则把它当字面量收下——**合法**。
    // 手写校验八成会拒掉它，于是用户明明能搜的东西被挡住。这条钉住的是那个设计选择本身：
    // 判断必须交给最终执行这个模式的那个引擎，任何近似都会和它分歧。
    expect(() => new RegExp('a{', 'g')).not.toThrow()
    const addon = fakeAddon()
    expect(runTerminalSearch(addon, 'a{', { ...ALL_ON, regex: true }, 'next')).toEqual({})
    expect(addon.findNext).toHaveBeenCalled()
  })

  it('同样的模式在正则关着时是普通字面量，照常搜', () => {
    const addon = fakeAddon()
    // `[` 作为字面量完全合法——校验只能在开了正则时生效，否则等于把方括号从搜索里禁掉了。
    const outcome = runTerminalSearch(addon, '[', DEFAULT_TERMINAL_SEARCH_TOGGLES, 'next')
    expect(addon.findNext).toHaveBeenCalled()
    expect(outcome).toEqual({})
  })

  it('打完整了就恢复搜索，提示消失', () => {
    const addon = fakeAddon()
    const regexOn = { ...DEFAULT_TERMINAL_SEARCH_TOGGLES, regex: true }
    expect(runTerminalSearch(addon, '[warn', regexOn, 'next').notice).toBeTruthy()
    expect(addon.findNext).not.toHaveBeenCalled()
    const done = runTerminalSearch(addon, '[warn]', regexOn, 'next')
    expect(addon.findNext).toHaveBeenCalled()
    // notice 必须真的消失。留着上一次的提示，用户看到的是"搜到了但还说我写错了"。
    expect(done.notice).toBeUndefined()
    expect(optionsSentTo(addon).regex).toBe(true)
  })

  it('模式不合法时不清高亮——那是上一次的有效结果', () => {
    const addon = fakeAddon()
    runTerminalSearch(addon, '[', { ...DEFAULT_TERMINAL_SEARCH_TOGGLES, regex: true }, 'next')
    expect(addon.acquire).not.toHaveBeenCalled()
    expect(addon.release).not.toHaveBeenCalled()
  })

  it('查询清空才清高亮，且不给提示', () => {
    const addon = fakeAddon()
    const outcome = runTerminalSearch(addon, '', ALL_ON, 'next')
    expect(addon.release).toHaveBeenCalledOnce()
    expect(addon.acquire).not.toHaveBeenCalled()
    expect(addon.findNext).not.toHaveBeenCalled()
    // 面板刚打开、还没输字就挂一句提示是噪音。
    expect(outcome.notice).toBeUndefined()
  })
})

describe('翻转开关', () => {
  it('只翻中指定的那一个，其余不动', () => {
    expect(toggleTerminalSearch(DEFAULT_TERMINAL_SEARCH_TOGGLES, 'regex')).toEqual({
      caseSensitive: false,
      regex: true,
      wholeWord: false
    })
    expect(toggleTerminalSearch(ALL_ON, 'wholeWord')).toEqual({
      caseSensitive: true,
      regex: true,
      wholeWord: false
    })
  })

  it('返回新对象，不原地改', () => {
    const before = { ...DEFAULT_TERMINAL_SEARCH_TOGGLES }
    const after = toggleTerminalSearch(before, 'caseSensitive')
    // 原地改的话 React 认不出变化，按钮按下去不会重绘。
    expect(after).not.toBe(before)
    expect(before.caseSensitive).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// 面板本身。组件测试用 renderToStaticMarkup，effect 不跑、点击发不出去，所以这几条读源码
// 断言接线——它们要挡的正是"逻辑全对但界面上根本没有这三个按钮"。
// ---------------------------------------------------------------------------
describe('搜索面板把三个开关露出来', () => {
  const view = readFileSync(
    new URL('../src/renderer/src/components/TerminalView.tsx', import.meta.url),
    'utf8'
  )

  it('三个开关都有按钮，各自带无障碍标签', () => {
    for (const label of ['Match case', 'Use regular expression', 'Match whole word']) {
      expect(view).toContain(label)
    }
    for (const key of ['caseSensitive', 'regex', 'wholeWord']) {
      expect(view).toContain(`key: '${key}'`)
    }
  })

  it('那份开关清单真的被渲染出来，不是躺在常量里', () => {
    // 上一条断言的字符串全在 SEARCH_TOGGLES 常量里——只测常量的话，把 .map 整段删掉它还是绿的。
    // 这条盯渲染本身：清单要被 map 成按钮，每个按钮的开启态读的是这一项自己的 key。
    expect(view).toMatch(/SEARCH_TOGGLES\.map\(/)
    expect(view).toMatch(/aria-pressed=\{searchToggles\[key\]\}/)
  })

  it('开启态同时走 aria-pressed 和 data-active', () => {
    // 只有颜色的话，色觉差异下读不出哪个开着；aria-pressed 让屏幕阅读器也读得出。
    expect(view).toContain('aria-pressed={searchToggles[key]}')
    expect(view).toContain('data-active=')
  })

  it('点开关时把翻转后的新状态传进搜索，不读 state', () => {
    // setState 是异步的：这里若在 setSearchToggles(next) 之后传 searchToggles，
    // 读到的还是翻转前的值，于是第一次点不生效、第二次才生效。
    expect(view).toMatch(/const next = toggleTerminalSearch\(searchToggles, key\)/)
    expect(view).toMatch(/searchWith\(searchQuery,\s*next\)/)
  })

  it('每一处搜索调用都带上当前开关，一处都不能漏', () => {
    // 第一轮 review 抓到的洞：打字/回车/上一个/下一个这条**最常走**的路曾经经过一个替你读
    // state 的 searchTerminal(query) 包装，把它换成默认开关，30 条断言一条都不红——
    // 而用户点完开关后的下一次击键就会静默退回全关。
    //
    // 真正的保证是 searchWith 的 toggles 参数**没有默认值**：漏传编译不过。类型挡不住的是
    // "传了，但传的是常量而不是当前状态"——那正是当初那个洞的形状，所以这一条专盯它。
    //
    // 先去注释：注释里描述规则的文字不是规则本身（同 surface-selection-contract.test.ts）。
    const code = view.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
    // 括号要配平地取完整实参：`[^)]*` 会在第一个右括号处截断，于是
    // `searchWith(q, resolveToggles(searchToggles))` 这种完全正确的写法会被误判成红。
    const calls: string[] = []
    for (const match of code.matchAll(/(?<!function\s)\bsearchWith\(/g)) {
      let depth = 1
      let i = match.index! + match[0].length
      const start = i
      while (i < code.length && depth > 0) {
        if (code[i] === '(') depth += 1
        else if (code[i] === ')') depth -= 1
        i += 1
      }
      calls.push(code.slice(start, i - 1).trim())
    }
    // 扫描式断言必须自证扫到了东西——扫到空集的 for 循环永远是绿的。
    expect(calls.length).toBeGreaterThanOrEqual(5)
    for (const args of calls) {
      // 开关必须**来自当前状态**（searchToggles，或由它翻转出来的 next），不能是常量。
      expect(args).toMatch(/\b(searchToggles|next)\b/)
      expect(args).not.toContain('DEFAULT_TERMINAL_SEARCH_TOGGLES')
    }
    // 那个会读 state 的便捷包装不能回来（精确到函数声明的形状：`searchTerminalFromSurface`
    // 是 lib 里那个显式收参的转发出口，不是这个陷阱，别把它一起误伤）。
    expect(code).not.toMatch(/function searchTerminal\s*\(/)

    // 而 searchWith 的函数体必须**只有转发这一句**，别的什么都不许有。
    //
    // 这条比"含有 searchTerminalFromSurface"严得多，因为它守的是那个真正的盲点：本仓跑不到
    // 组件的渲染体，所以"这层壳有没有被执行到"没有任何断言够得着——在 searchWith 第一行插
    // 一句 `if (query !== undefined) return`，搜索四条通路（打字、Enter、上一个/下一个、
    // 点开关）对用户全部失效，而 40 条断言全绿。搬进 lib 只让**内容**可测，壳自身照旧。
    //
    // 能守的是让这层壳退化成"没有地方可插"：函数体恰好是一个转发语句，多一行就红。
    // 判据不是行数（换行会假红），是「去掉注释后，整个函数体就是那一次调用」。
    const body = code.slice(code.indexOf('function searchWith'))
    const searchWithBody = body.slice(body.indexOf('{', body.indexOf('): void')) + 1, body.indexOf('\n  }'))
    expect(
      searchWithBody.trim(),
      'searchWith 里出现了转发以外的语句——那一层跑不到，插进去的东西没有任何断言够得着'
    ).toMatch(/^searchTerminalFromSurface\(\{[\s\S]*\}\)$/)
  })

  it('提示的 live region 常驻，只换里面的文字', () => {
    // 读屏播报的是**已存在区域内的内容变化**；连同区域一起插进来的文字，好几款读屏都不念。
    // 所以 role="status" 那个节点不能条件挂载，只能靠 hidden 收起来。
    expect(view).toMatch(/role="status" hidden=\{!searchNotice\}/)
    // 条件挂载的写法不能回来（`?? ''` 是内容兜底，不是条件挂载，别误伤）。
    expect(view).not.toMatch(/\{searchNotice \?\s*\(/)
  })

  it('提示由 runTerminalSearch 的结果驱动，不由组件自己判', () => {
    // 从 UI 发起那一步现在是 searchTerminalFromSurface，跑得到，所以判据落在**行为**上而不是
    // 那行代码长什么样。此前这里是一条 toMatch 文本断言，而文本看不见"这一行有没有被执行到"：
    // 在 searchWith 第一行插一句早退，搜索四条通路（打字、Enter、上一个/下一个、点开关）
    // 对用户全部失效，40 条断言全绿（实测）。
    const addon = fakeAddon()
    const notices: Array<string | undefined> = []

    // 正则打到一半：不发起搜索，但要如实说明这次没搜。
    searchTerminalFromSurface({
      owner: addon,
      query: '[warn',
      toggles: { ...ALL_ON, regex: true },
      direction: 'next',
      showNotice: (notice) => notices.push(notice),
      clearCount: () => {}
    })
    expect(addon.findNext).not.toHaveBeenCalled()
    expect(notices).toEqual(['Incomplete regular expression'])

    // 打完了：真发起，且把上一轮的提示清掉——留着它用户会以为这次也没搜。
    searchTerminalFromSurface({
      owner: addon,
      query: '[warn]',
      toggles: { ...ALL_ON, regex: true },
      direction: 'next',
      showNotice: (notice) => notices.push(notice),
      clearCount: () => {}
    })
    expect(addon.findNext).toHaveBeenCalledTimes(1)
    expect(notices).toEqual(['Incomplete regular expression', undefined])
  })

  it('方向与开关原样转发，不在这一层被改写', () => {
    // 这一层只是转发，所以它唯一会坏的方式就是转发错：把 previous 丢了（上一个变下一个）、
    // 或把开关换成默认值（用户点了却什么也不变）。两者都在这里定死。
    const addon = fakeAddon()
    searchTerminalFromSurface({
      owner: addon,
      query: 'needle',
      toggles: ALL_ON,
      direction: 'previous',
      showNotice: () => {},
      clearCount: () => {}
    })

    expect(addon.findNext).not.toHaveBeenCalled()
    expect(addon.findPrevious).toHaveBeenCalledTimes(1)
    expect(optionsSentTo(addon, true)).toMatchObject({
      caseSensitive: true,
      regex: true,
      wholeWord: true
    })
  })

  it('addon 还没挂上时一步都不发生，也不留下提示', () => {
    // 面板刚开、addon 未就绪时按了快捷键——那不是缺陷，但此刻既不许搜，也不许写一句
    // 针对上一轮的提示上去。`showNotice` 一次都不许被调，否则会把界面的提示清成空
    // （或写成别的），而实际上什么都没发生。
    const showNotice = vi.fn()
    searchTerminalFromSurface({
      owner: null,
      query: 'needle',
      toggles: ALL_ON,
      direction: 'next',
      showNotice,
      clearCount: () => {}
    })
    expect(showNotice).not.toHaveBeenCalled()
  })

  it('关掉面板时清掉提示', () => {
    // 留着的话，下次打开会挂着一句针对上次输入的「正则还不完整」，而那时输入框是空的。
    const closeSearch = view.slice(view.indexOf('function closeSearch'))
    expect(closeSearch.slice(0, closeSearch.indexOf('\n  }'))).toContain('setSearchNotice(undefined)')
  })

  it('开启态是实心填充，不是描边', () => {
    // 控件语言：选中只用一个几何信号（docs/design/presentation/shared-rules.md）。
    const css = allStyles()
    const active = css.slice(css.indexOf('.terminal-search__toggle[data-active]'))
    const rule = active.slice(0, active.indexOf('}'))
    expect(rule).toContain('background: var(--green)')
    expect(rule).not.toContain('border')
  })
})
