import { describe, expect, it, vi } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { TerminalViewportSynchronizer } from '../src/renderer/src/lib/terminal-viewport-sync'
import { parseTsx } from './helpers/effect-reachability'

// ---------------------------------------------------------------------------
// Guard 2 — 改字号必须真的重排已开着的终端，不只是「调了 setter」。
//
// 一个字号变化的形状很特别：容器 CSS 像素**没变**，但每个格子的像素尺寸变了，于是整块 grid
// （cols/rows）都动了。这正好撞上 `fitAndSynchronize` 的抖动闸——它认为「grid 变了但容器像素
// 没变」是 WebGL/DOM cell-metric 的瞬时抖动，直接 return 不 fit。所以一次**普通的**
// observeViewport() 在字号变化后会被这道闸静默吞掉，PTY 永远收不到新的行列数、TUI 按旧网格串行。
//
// 判据因此是**行为**的：把 synchronizer 放进「上次成功 fit 的像素 == 现在的像素、但 grid 发散」
// 这个精确场景里，
//   · 普通 observeViewport() 一路跑完 → resize **没有**被调用（抖动闸挡住，这是缺陷形状）；
//   · synchronizeCellMetrics() 一路跑完 → resize **被**调用且带新 grid（缺陷被治好）。
// 只断言「setter 被调过」是数不出这个差别的——那正是本仓反复记录的假绿。
// ---------------------------------------------------------------------------

const frameHarness = () => {
  let nextId = 0
  const callbacks = new Map<number, FrameRequestCallback>()
  return {
    request(callback: FrameRequestCallback) {
      nextId += 1
      callbacks.set(nextId, callback)
      return nextId
    },
    cancel(frameId: number) {
      callbacks.delete(frameId)
    },
    async runAll() {
      // Drain every queued frame, including ones a frame schedules while running, so the stability
      // loop settles exactly as it does in the browser.
      for (let guard = 0; guard < 64 && callbacks.size > 0; guard += 1) {
        const entry = callbacks.entries().next().value as [number, FrameRequestCallback] | undefined
        if (!entry) break
        callbacks.delete(entry[0])
        entry[1](0)
        await Promise.resolve()
      }
    }
  }
}

/**
 * A synchronizer that has already gone live and settled on a fitted grid at a fixed container size —
 * the exact preconditions the wobble gate reads. `cellPx` is how many CSS px one cell takes on each
 * axis; raising it (a bigger font) shrinks the proposed grid while the container pixels stay put.
 */
async function liveSettledSynchronizer() {
  const frames = frameHarness()
  const viewportPx = { width: 1200, height: 800 }
  let cellPx = { w: 10, h: 20 }
  const gridFor = () => ({
    cols: Math.floor(viewportPx.width / cellPx.w),
    rows: Math.floor(viewportPx.height / cellPx.h)
  })
  let actual = gridFor()
  const resize = vi.fn(async (_size: { cols: number; rows: number }) => true)
  const sync = new TerminalViewportSynchronizer({
    proposeGrid: () => gridFor(),
    fit: () => { actual = gridFor() },
    readGrid: () => actual,
    resize,
    requestFrame: frames.request,
    cancelFrame: frames.cancel,
    measureViewport: () => ({ ...viewportPx })
  })
  await sync.startLiveSynchronization()
  await frames.runAll()
  resize.mockClear()
  return {
    sync,
    resize,
    runAll: frames.runAll,
    // Simulate a font-size change: same container pixels, larger cells ⇒ the grid diverges while
    // measureViewport keeps returning the last-fitted pixels. This is precisely the wobble shape.
    growFont() { cellPx = { w: 12, h: 24 } }
  }
}

describe('terminal font-size live refit reaches the PTY', () => {
  it('自检：字号变化确实制造「grid 发散、容器像素不变」这个抖动闸场景', async () => {
    const harness = await liveSettledSynchronizer()
    harness.growFont()
    // 普通 observe 走完后 resize 一次都没有——证明抖动闸真的把这个形状挡住了。若这条为假，
    // 下面那条「synchronizeCellMetrics 能穿过」就不再证明任何东西（场景本身就不需要穿透）。
    harness.sync.observeViewport()
    await harness.runAll()
    expect(harness.resize).not.toHaveBeenCalled()
  })

  it('synchronizeCellMetrics 穿过抖动闸，把新 grid 送到 PTY', async () => {
    const harness = await liveSettledSynchronizer()
    harness.growFont()
    harness.sync.synchronizeCellMetrics()
    await harness.runAll()
    // 更大的字号 ⇒ 更少的行列。容器 1200×800、cell 12×24 ⇒ 100×33。
    expect(harness.resize).toHaveBeenCalledWith({ cols: 100, rows: 33 })
  })

  it('普通 observeViewport 与 synchronizeCellMetrics 在同一场景下结果相反', async () => {
    // 把两条路并排跑在同一初始状态上：差异只来自 synchronizeCellMetrics 清掉了像素基线。
    const viaObserve = await liveSettledSynchronizer()
    viaObserve.growFont()
    viaObserve.sync.observeViewport()
    await viaObserve.runAll()

    const viaSync = await liveSettledSynchronizer()
    viaSync.growFont()
    viaSync.sync.synchronizeCellMetrics()
    await viaSync.runAll()

    expect(viaObserve.resize).not.toHaveBeenCalled()
    expect(viaSync.resize).toHaveBeenCalledTimes(1)
  })
})

// The mounted view test in terminal-webgl-visibility exercises live changes.
// Call sites still need a separate check because omitting the optional prop
// silently selects the default, even when the user chose another size.
describe('每个 TerminalView 渲染点都把字号传进去', () => {
  const rendererRoot = fileURLToPath(new URL('../src/renderer/src', import.meta.url))

  /** renderer 树下所有 .tsx 的绝对路径（递归；TerminalView 自己的定义文件除外）。 */
  function allRendererTsx(dir: string): string[] {
    const found: string[] = []
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) found.push(...allRendererTsx(full))
      else if (entry.name.endsWith('.tsx') && entry.name !== 'TerminalView.tsx') found.push(full)
    }
    return found
  }

  /** 一个 `<TerminalView …>` 渲染点：文件名 + 它给 fontSize 的表达式（缺席**或显式 undefined** 时为 undefined）。 */
  interface RenderSite {
    readonly file: string
    readonly fontSizeExpression: string | undefined
    /** 这个渲染点上有没有一个**看不透**的 spread——它可能悄悄带着 fontSize，只能放行。 */
    readonly spreadsUnknownProps: boolean
  }

  /**
   * 这个文件里，哪些标识符指向 TerminalView。
   *
   * 判据不能只认「标签名字面上叫 TerminalView」：`import { TerminalView as TV }` 与
   * `const TV = TerminalView` 都是合法写法，而它们让渲染点**整个**从扫描面消失——漏传 fontSize
   * 最容易藏身的地方恰恰在那里（审计实测：套一层别名，判据 9 条全绿）。所以从 import 绑定出发，
   * 再把「直接赋值给另一个名字」闭包到不动点，链式别名也认得。
   *
   * 起点里保留裸 `TerminalView`：即使某天改从 barrel 导入、import 那一支认不出来，射程也只增不减。
   */
  function terminalViewAliases(sourceFile: ts.SourceFile): ReadonlySet<string> {
    const names = new Set<string>(['TerminalView'])
    const collectImports = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const bindings = node.importClause?.namedBindings
        if (bindings && ts.isNamedImports(bindings)) {
          for (const element of bindings.elements) {
            if ((element.propertyName ?? element.name).text === 'TerminalView') names.add(element.name.text)
          }
        }
      }
      ts.forEachChild(node, collectImports)
    }
    collectImports(sourceFile)

    for (let grew = true; grew; ) {
      grew = false
      const collectAliases = (node: ts.Node): void => {
        if (
          ts.isVariableDeclaration(node) &&
          ts.isIdentifier(node.name) &&
          node.initializer &&
          ts.isIdentifier(node.initializer) &&
          names.has(node.initializer.text) &&
          !names.has(node.name.text)
        ) {
          names.add(node.name.text)
          grew = true
        }
        ts.forEachChild(node, collectAliases)
      }
      collectAliases(sourceFile)
    }
    return names
  }

  /**
   * 这个对象字面量里，有没有一个键叫 fontSize（或一个看不透的嵌套 spread）。
   */
  function literalMayCarryFontSize(literal: ts.ObjectLiteralExpression): boolean {
    return literal.properties.some((property) => {
      if (ts.isSpreadAssignment(property)) return true
      const name = property.name
      if (!name) return true
      if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text === 'fontSize'
      return true
    })
  }

  /**
   * 这个 spread 有没有可能带上 fontSize。
   *
   * `{...props}` 里装着什么静态看不出来，只能放行。但 `{...{ session }}` 是**对象字面量**，
   * 它带什么一目了然——审计实测的第一种绕法正是这一种：把 props 写成字面量 spread，无条件的豁免
   * 就不再问 fontSize 了，而那个 spread 证明性地不可能携带它。
   *
   * 第二种绕法只多绕一道弯：先 `const viewProps = { session, themeId, … }`（不含 fontSize），
   * 再 `<TerminalView {...viewProps} />`。它不是字面量表达式，于是「非字面量一律放行」把这个渲染
   * 点整个豁免掉了——审计实测 14 条全绿，而 SessionPane 的终端从此永久钉在 12px。这不是刁钻写法，
   * 一次平常的「把 props 提出去」重构就会产生。所以标识符 spread 要**回查它的绑定**：同文件里
   * 有一个初始化式是对象字面量的 const，就按那个字面量判；查不到（形参、import、函数返回值、
   * 后续被改写）才回到放行。
   */
  function spreadMayCarryFontSize(
    attribute: ts.JsxSpreadAttribute,
    parsed: ts.SourceFile
  ): boolean {
    const expression = attribute.expression
    if (ts.isObjectLiteralExpression(expression)) return literalMayCarryFontSize(expression)
    if (!ts.isIdentifier(expression)) return true
    const resolved = objectLiteralBoundTo(parsed, expression.text)
    return resolved ? literalMayCarryFontSize(resolved) : true
  }

  /**
   * 同文件里 `const <name> = { … }` 绑定的那个对象字面量。
   *
   * 只认 const：`let` 可以在别处被换掉，那时源码里看到的字面量不再是渲染时的取值，按它判会打假红。
   * 同名声明出现多次（不同作用域）时放弃——分辨不出渲染点看见的是哪一个，宁可放行也不误伤。
   */
  function objectLiteralBoundTo(
    parsed: ts.SourceFile,
    name: string
  ): ts.ObjectLiteralExpression | undefined {
    const found: ts.ObjectLiteralExpression[] = []
    const visit = (node: ts.Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === name &&
        node.initializer &&
        ts.isObjectLiteralExpression(node.initializer) &&
        ts.isVariableDeclarationList(node.parent) &&
        (node.parent.flags & ts.NodeFlags.Const) !== 0
      ) {
        found.push(node.initializer)
      }
      ts.forEachChild(node, visit)
    }
    visit(parsed)
    return found.length === 1 ? found[0] : undefined
  }

  /** `undefined` / `void 0`：属性在场，取值却等于缺席。 */
  function isUndefinedExpression(expression: ts.Expression): boolean {
    if (ts.isVoidExpression(expression)) return true
    return ts.isIdentifier(expression) && expression.text === 'undefined'
  }

  /** 从一份源码里取出全部 `<TerminalView …>` 渲染点。抽成函数是为了让下面的反向自检**执行这一份**。 */
  function renderSitesIn(fileName: string, source: string): RenderSite[] {
    const parsed = parseTsx(fileName, source)
    const aliases = terminalViewAliases(parsed)
    const sites: RenderSite[] = []
    const visit = (node: ts.Node): void => {
      const opening = ts.isJsxOpeningElement(node)
        ? node
        : ts.isJsxSelfClosingElement(node)
          ? node
          : undefined
      if (opening && aliases.has(opening.tagName.getText(parsed))) {
        let fontSizeExpression: string | undefined
        let spreadsUnknownProps = false
        for (const attribute of opening.attributes.properties) {
          if (ts.isJsxSpreadAttribute(attribute)) {
            if (spreadMayCarryFontSize(attribute, parsed)) spreadsUnknownProps = true
            continue
          }
          if (!ts.isJsxAttribute(attribute)) continue
          if (attribute.name.getText(parsed) !== 'fontSize') continue
          const initializer = attribute.initializer
          if (initializer && ts.isJsxExpression(initializer) && initializer.expression) {
            // `fontSize={undefined}` 在语法上「传了」，在语义上等于没传：默认值照样兜底，
            // 那一格终端仍旧钉死在 12。只问属性在不在的判据会放行它（审计实测过的绕法）。
            if (!isUndefinedExpression(initializer.expression)) {
              fontSizeExpression = initializer.expression.getText(parsed)
            }
          }
        }
        sites.push({ file: fileName, fontSizeExpression, spreadsUnknownProps })
      }
      ts.forEachChild(node, visit)
    }
    visit(parsed)
    return sites
  }

  function terminalViewRenderSites(): RenderSite[] {
    return allRendererTsx(rendererRoot).flatMap((file) =>
      renderSitesIn(path.basename(file), readFileSync(file, 'utf8'))
    )
  }

  /** 判据本体：哪些渲染点没有把一个真取值交给 fontSize。 */
  function sitesMissingFontSize(sites: readonly RenderSite[]): string[] {
    return sites
      .filter((site) => site.fontSizeExpression === undefined && !site.spreadsUnknownProps)
      .map((site) => site.file)
  }

  it('渲染点被真的枚举到了（自检：判据不是在空集合上恒真）', () => {
    // 没有这条，扫描面一旦写错（改了目录、后缀、标签名），下面那条就在空数组上恒真，
    // 而它正是要抓「有渲染点漏传」的那条判据。
    const sites = terminalViewRenderSites()
    expect(sites.length, 'renderer 树里应能找到 <TerminalView> 的渲染点').toBeGreaterThan(0)
  })

  it('自检：文本上看得见的每个 `<TerminalView` 渲染点，AST 那侧都找到了', () => {
    // 用一个**机制完全不同**的下界（纯文本）给 AST 扫描兜底：目录写错、后缀过滤写错、标签匹配
    // 写坏，任何一种都让 AST 那侧静默少扫，而上面那条「>0」照旧绿。反过来不成立——别名写法
    // 文本看不见，那正是 AST 那侧多出来的射程，所以这里只做下界，不做相等。
    const textual = allRendererTsx(rendererRoot)
      .filter((file) => readFileSync(file, 'utf8').includes('<TerminalView'))
      .map((file) => path.basename(file))
      .sort()
    expect(textual.length, '文本下界本身为空，这条自检会恒真').toBeGreaterThan(0)
    const found = new Set(terminalViewRenderSites().map((site) => site.file))
    expect(
      textual.filter((file) => !found.has(file)),
      'AST 扫描漏掉了这些文本上明摆着的渲染点，说明扫描面坏了'
    ).toEqual([])
  })

  // ── 三条反向自检：审计实测过的三种绕法，判据必须把它们认成「漏传」 ───────────────
  // 每条单独一个 it：挤在一起时先失败的那条会让后面的成为死代码（本仓 #742 那一族）。
  // 输入是合成源码，但被检验的是**提取器本身**——真判据仍然跑在真实树上，两者不互相背书。

  it('反向自检：`fontSize={undefined}` 必须被认成漏传', () => {
    const sites = renderSitesIn('Synthetic.tsx', '<TerminalView session={s} fontSize={undefined} />')
    expect(sites.length).toBe(1)
    expect(sitesMissingFontSize(sites)).toEqual(['Synthetic.tsx'])
  })

  it('反向自检：别名渲染（`const TV = TerminalView`）不许逃出扫描面', () => {
    const sites = renderSitesIn(
      'Synthetic.tsx',
      "import { TerminalView } from './TerminalView'\nconst TV = TerminalView\nexport const X = () => <TV session={s} />\n"
    )
    expect(sites.length, '别名渲染点没被认出来，等于整个渲染点从判据里消失').toBe(1)
    expect(sitesMissingFontSize(sites)).toEqual(['Synthetic.tsx'])
  })

  it('反向自检：证明性地带不了 fontSize 的字面量 spread 不构成豁免', () => {
    const sites = renderSitesIn('Synthetic.tsx', '<TerminalView {...{ session: s }} />')
    expect(sites.length).toBe(1)
    expect(sitesMissingFontSize(sites)).toEqual(['Synthetic.tsx'])
  })

  it('反向自检：spread 一个同文件 const 对象（不含 fontSize）也不构成豁免', () => {
    // 审计实测的绕法：把 props 提成一个局部 const 再 spread。它不是字面量表达式，于是
    // 「非字面量一律放行」把整个渲染点豁免掉——14 条全绿，而那一格终端永久 12px。
    // 一次平常的重构就长这样，所以标识符 spread 必须回查绑定。
    const sites = renderSitesIn(
      'Synthetic.tsx',
      'const viewProps = { session: s, visible: true }\nexport const X = () => <TerminalView {...viewProps} />\n'
    )
    expect(sites.length).toBe(1)
    expect(sitesMissingFontSize(sites)).toEqual(['Synthetic.tsx'])
  })

  it('自检：那个 const 里带着 fontSize 时必须放行（回查绑定不是一律判红）', () => {
    // 对称的另一半：同一条回查路径既要认出「不含 fontSize」，也要认出「含」。
    // 只测前者的话，把 literalMayCarryFontSize 改成恒 false 仍然全绿。
    const sites = renderSitesIn(
      'Synthetic.tsx',
      'const viewProps = { session: s, fontSize: size }\nexport const X = () => <TerminalView {...viewProps} />\n'
    )
    expect(sites.length).toBe(1)
    expect(sitesMissingFontSize(sites)).toEqual([])
  })

  it('自检：查不到绑定的标识符 spread 仍然放行（形参、import、被改写的 let）', () => {
    // 回查不到就回到放行——判红等于对合法写法误伤。`let` 刻意排除：源码里那个字面量不保证是
    // 渲染时的取值。
    const sites = renderSitesIn(
      'Synthetic.tsx',
      'let viewProps = { session: s }\nexport const X = () => <TerminalView {...viewProps} />\n'
    )
    expect(sites.length).toBe(1)
    expect(sitesMissingFontSize(sites)).toEqual([])
  })

  it('自检：看不透的 spread 仍然放行（判据不许对合法写法打假红）', () => {
    // 对称的另一半。`{...props}` 里有没有 fontSize 静态答不了，判成漏传就是误伤——
    // 一个会打假红的守卫最后一定被删掉，那才是真正的损失。
    const sites = renderSitesIn('Synthetic.tsx', '<TerminalView {...props} />')
    expect(sites.length).toBe(1)
    expect(sitesMissingFontSize(sites)).toEqual([])
  })

  it('没有任何渲染点漏掉 fontSize（漏掉即那一格终端永久钉死在默认值）', () => {
    // `fontSize?: number` 带默认值，所以漏传是合法 TS——tsc 不会响。漏传的后果不是崩溃而是静默：
    // 那一格终端永远 12，用户在设置里怎么调都没反应，且与同屏其他终端不一致。
    const missing = sitesMissingFontSize(terminalViewRenderSites())
    expect(
      missing,
      `这些文件渲染 <TerminalView> 却没传 fontSize：${missing.join(', ')}。` +
        'prop 有默认值，因此漏传不会有编译错，只会让那一格终端永久停在 TERMINAL_FONT_SIZE_DEFAULT。'
    ).toEqual([])
  })
})
