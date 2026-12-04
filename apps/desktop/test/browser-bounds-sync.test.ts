import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  FOCUS_RING_WIDTH_PROPERTY,
  LatestBrowserBoundsSynchronizer,
  focusRingInsetOf,
  focusRingYieldOf,
  nativeBoundsClearOfFocusRing,
  regionAncestorOf,
  rendererCssBoundsToWindowDip
} from '../src/renderer/src/lib/browser-bounds-sync.js'
import { REGION_CLASS } from '../src/renderer/src/lib/region-focus.js'
import { normalizeBrowserBounds } from '../src/shared/browser-bounds.js'

function deferred() {
  let resolve = () => {}
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

/**
 * 一个身上挂着指定计算样式的元素替身。
 *
 * `focusRingInsetOf` 走 `getComputedStyle(element)`，那是全局函数而不是元素方法，所以不能只捏元素——
 * 要在这一格里把它换掉。用 `vi.stubGlobal` 而不是直接赋值，收尾由 vitest 负责（`unstubAllGlobals`），
 * 不会漏到别的测试里。
 */
function withComputedStyle(style: Record<string, unknown>): Element {
  const element = { nodeType: 1 } as unknown as Element
  vi.stubGlobal('getComputedStyle', (target: unknown) => {
    expect(target, 'focusRingInsetOf 取的不是传进去的那个元素').toBe(element)
    return style
  })
  return element
}

afterEach(() => vi.unstubAllGlobals())

describe('native Browser bounds synchronization', () => {
  it.each([
    { zoomFactor: 1, expected: { x: 120, y: 50, width: 640, height: 480 } },
    { zoomFactor: 1.25, expected: { x: 150, y: 62.5, width: 800, height: 600 } },
    { zoomFactor: 0.8, expected: { x: 96, y: 40, width: 512, height: 384 } }
  ])('maps Renderer CSS pixels to window DIP at $zoomFactor zoom', ({ zoomFactor, expected }) => {
    expect(rendererCssBoundsToWindowDip(
      { x: 120, y: 50, width: 640, height: 480 },
      zoomFactor
    )).toEqual(expected)
  })

  it('submits live resize geometry instead of leaving a stale native viewport visible', async () => {
    const apply = vi.fn(async () => {})
    const sync = new LatestBrowserBoundsSynchronizer(apply, vi.fn())

    sync.observe({ x: 10.2, y: 20.6, width: 800.1, height: 500.8 })
    await vi.waitFor(() => expect(apply).toHaveBeenCalledOnce())
    expect(apply).toHaveBeenCalledWith({ x: 10, y: 21, width: 800, height: 501 }, undefined)
  })

  it('keeps one request in flight and collapses a resize burst to its latest value', async () => {
    const first = deferred()
    const apply = vi.fn()
      .mockImplementationOnce(async () => await first.promise)
      .mockResolvedValue(undefined)
    const sync = new LatestBrowserBoundsSynchronizer(apply, vi.fn())

    sync.observe({ x: 0, y: 40, width: 900, height: 600 })
    sync.observe({ x: 0, y: 40, width: 850, height: 550 })
    sync.observe({ x: 0, y: 40, width: 800, height: 500 })
    expect(apply).toHaveBeenCalledOnce()

    first.resolve()
    await vi.waitFor(() => expect(apply).toHaveBeenCalledTimes(2))
    expect(apply).toHaveBeenLastCalledWith({ x: 0, y: 40, width: 800, height: 500 }, undefined)
  })

  it('turns transient zero geometry into an immediate hide without reporting an error', async () => {
    const apply = vi.fn(async () => {})
    const reportError = vi.fn()
    const sync = new LatestBrowserBoundsSynchronizer(apply, reportError)

    sync.observe({ x: 0, y: 0, width: 0, height: 500 })
    await vi.waitFor(() => expect(apply).toHaveBeenCalledWith(null, undefined))
    expect(reportError).not.toHaveBeenCalled()
  })
})

/**
 * 交出去的矩形**逐字节**等于共用判定的答案——这一侧的「壳有没有偷偷再动一手」（#712）。
 *
 * 为什么单独一族而不是靠上面那几条：上面每一条都自带一个手写的期望矩形，于是只钉住了被它挑到的那
 * 几个输入。真正发生过的绕法是在壳里**共用调用之后**再夹一次——`const M = Math` 加
 * `M.max(7, …)`——它对 `{800.1, 500.8}` 这种大矩形毫无影响，所以那几条一条都不红（实测：3 suite
 * 67 条全绿），而任何窄于 7px 的 Region 被静默拉宽。normalization 那份的结构层按 `Math.xxx()` 的
 * **形状**判，别名写法也逃得掉；它文件头此前声称「绕过它的写法…要么产出与共用判定不同的取值而被行为
 * 层抓住」——那句话在这一族存在之前是假的，因为当时没有任何行为断言驱动这个壳。
 *
 * 期望值取自 {@link normalizeBrowserBounds} 本身而不是写死的字面量，是刻意的：这一族要判的性质就是
 * 「壳交出去的 === 共用判定算出来的」，用同一个函数当参照，恒等关系才是被断言的东西。这不违反
 * 「期望值不能由被测对象算出」——被测对象是**壳**，参照物在另一个模块，而那个模块自己的取值正确性由
 * browser-bounds-normalization 那份用写死的字面量钉着。两份合起来才完整：这一族只管转发是否忠实。
 */
describe('接线层：壳交出去的就是共用判定的答案（#712）', () => {
  // 每个输入都挑成「随手补一道地板/取整就会被打破」的形状。窄边那两条是 #712 的靶子本身。
  const FORWARDED = [
    { why: '窄于常见地板值的宽（7px 之下）', bounds: { x: 4, y: 9, width: 3, height: 260 } },
    { why: '窄于常见地板值的高', bounds: { x: 4, y: 9, width: 260, height: 2 } },
    { why: '两边都窄', bounds: { x: 0, y: 0, width: 1, height: 1 } },
    { why: '负原点（唯一真正承重的那道钳位）', bounds: { x: -0.6, y: -5, width: 40, height: 40 } },
    { why: '亚像素需要取整', bounds: { x: 10.4, y: 20.6, width: 800.2, height: 500.8 } },
    { why: '不足 1 物理像素的宽——拒绝成 null', bounds: { x: 0, y: 0, width: 0.9, height: 500 } },
    { why: '非有限数——拒绝成 null', bounds: { x: 0, y: 0, width: Number.NaN, height: 10 } }
  ] as const

  it.each(FORWARDED)('$why', async ({ bounds }) => {
    const apply = vi.fn(async () => {})
    const sync = new LatestBrowserBoundsSynchronizer(apply, vi.fn())

    sync.observe({ ...bounds })
    await vi.waitFor(() => expect(apply).toHaveBeenCalledOnce())
    expect(apply).toHaveBeenCalledWith(normalizeBrowserBounds(bounds), undefined)
  })

  it('判据没有落空——这一族里至少有一个输入的答案是「窄但可用」，否则全是 null 相等', () => {
    // 没有这一条，上面七条可以在「共用判定被改成恒 null 且壳也恒交 null」时全部通过：两边都是 null，
    // 恒等成立而产品彻底坏掉。这里要求参照物里真有非 null 的窄矩形，那才是 #712 的靶子形状。
    const narrow = FORWARDED
      .map(({ bounds }) => normalizeBrowserBounds(bounds))
      .filter((value): value is NonNullable<typeof value> => value !== null)
      .filter((value) => value.width < 7 || value.height < 7)
    expect(narrow.length, '没有任何「窄到会被地板改写」的可用矩形，这一族抓不到 #712 那种重夹')
      .toBeGreaterThan(0)
  })
})

/**
 * 原生视图必须给 Region 的焦点框让出位置（#341）。
 *
 * browser 那格的内容是窗口级的原生 `WebContentsView`，合成在**全部** renderer 像素之上——`z-index`、
 * 覆盖层、outline 一概盖不过它。所以在这一格，「焦点框画在内容之上」这条路根本不存在，只能几何让位：
 * 把原生视图的矩形按焦点框宽度往里推。
 *
 * 用无头浏览器验不出来（那儿没有原生视图），所以判据落在几何上。
 */
describe('原生视图给焦点框让位（#341）', () => {
  // stage 顶沿在 Region 下方 38px 处——那是 browser 工具条那一行，由 renderer 自己画。
  const REGION = { x: 100, y: 200, width: 800, height: 600 }
  const STAGE = { x: 100, y: 238, width: 800, height: 562 }

  it('把贴着 Region 的三边推进来，而顶沿不动', () => {
    const bounds = nativeBoundsClearOfFocusRing(STAGE, REGION, 2)

    // 左、右、下三边贴着 Region，各让开 2px。
    expect(bounds.x, '左沿没有让开焦点框').toBe(102)
    expect(bounds.x + bounds.width, '右沿没有让开焦点框').toBe(898)
    expect(bounds.y + bounds.height, '下沿没有让开焦点框').toBe(798)
    // 顶沿本来就在 Region 下方 38px（工具条那一行）——对它内缩会在工具条与网页之间凿出一条空隙。
    // 这就是选**求交**而不是「对 stage 四边内缩」的原因，也是这条断言唯一在守的东西。
    expect(bounds.y, '顶沿被推动了——工具条与网页之间会出现一条空隙').toBe(238)
  })

  it('stage 满铺整个 Region 时四边都让开', () => {
    // 独立窗口/无工具条的形态：stage 与 Region 同框，四边都贴着，于是四边都要推。
    const bounds = nativeBoundsClearOfFocusRing(REGION, REGION, 2)
    expect(bounds).toEqual({ x: 102, y: 202, width: 796, height: 596 })
  })

  it('环宽为 0 时原样返回（读不出宽度就退回旧行为，不凭猜推网页）', () => {
    expect(nativeBoundsClearOfFocusRing(STAGE, REGION, 0)).toEqual(STAGE)
  })

  it('负环宽在唯一入口就被挡住，不靠下游第二次钳位', () => {
    // 这条原来断言 `nativeBoundsClearOfFocusRing(STAGE, REGION, -4)` 原样返回——那是在给一层
    // 永远轮不到的钳位背书（本仓 two-budgets-guard-one-thing：两个预算守同一件事，短的那个只
    // 贡献假阴性）。负数**只能**从 focusRingInsetOf 进来，而它自己就不产出负数，所以求交那侧
    // 根本收不到负数。判据因此落在真正承重的那一处：消毒在取值口。
    const negative = { getPropertyValue: () => '-4px' }
    expect(
      focusRingInsetOf(withComputedStyle(negative)),
      '取值口放行了负环宽——原生视图会被往外推，盖住 Region 之外的像素'
    ).toBe(0)
    // 而且那个 0 会一路让求交变成「不让位」，与读不出宽度时同一个保守行为。
    expect(nativeBoundsClearOfFocusRing(STAGE, REGION, focusRingInsetOf(withComputedStyle(negative)))).toEqual(STAGE)
  })

  it('环宽取自那个自定义属性，不是任何绘制属性', () => {
    // 焦点框的画法已经换过两次（inset 阴影 → outline → 定位覆盖层）。按绘制属性取值的那一侧，
    // 每次换法都会静默读到 0、原生视图回到满铺，而两侧测试各自全绿。所以取的必须是那个属性名。
    const element = {
      // 故意让每一个绘制属性都给出一个**不同且非零**的数：如果实现改回读其中任何一个，
      // 下面的断言会读到那个数而不是 6，当场变红。恒真的风险也一并排除（没有一个值等于 6）。
      outlineOffset: '-3px',
      outlineWidth: '4px',
      borderWidth: '5px',
      getPropertyValue: (property: string) =>
        property === FOCUS_RING_WIDTH_PROPERTY ? '6px' : ''
    }
    expect(focusRingInsetOf(withComputedStyle(element))).toBe(6)
  })

  it('那个属性没声明时返回 0，而不是 NaN 灌进 setBounds', () => {
    // 读不出数的两种现场：非浏览器环境，与该元素身上没有这个属性（比如祖先链断了）。
    // 返回 NaN 会让 normalizeBounds 把整个矩形判成不可用、原生视图直接消失——比"框被遮住"坏得多。
    expect(focusRingInsetOf(withComputedStyle({ getPropertyValue: () => '' }))).toBe(0)
    expect(focusRingInsetOf(withComputedStyle({ getPropertyValue: () => 'inherit' }))).toBe(0)
    expect(focusRingInsetOf(withComputedStyle({ getPropertyValue: () => '0px' }))).toBe(0)
  })

  /**
   * 让位量的**极性**：只有聚焦的那一格让，其余格不让（#350）。
   *
   * 这条是行为层，与下面那条接线层分开。原来的缺陷不在算得对不对，而在这个判定根本不存在：
   * BrowserPane 只问「有没有 `.workbench-region` 祖先」，而环宽那个自定义属性声明在 `:root`
   * （tokens.css），任何 Region 都继承得到一个正数——于是每一格都内缩 2px。未聚焦的 browser 区
   * 被推进来，露出底下 `.browser-stage` 的 `--surface-0`（#111419）：网页多为浅色时那是一条
   * 看得见的深边，而它没有对应的绿环。用户看到的是"没聚焦的那格镶了一圈黑边"。
   *
   * 两侧都要钉住：只钉「聚焦时要让」，写死成 `return focusRingInsetOf(element)` 就通过（正是缺陷
   * 原样）；只钉「未聚焦时是 0」，写死成 `return 0` 也通过（焦点框三边重新被物理遮掉，#341 回归）。
   */
  it('让位量只在聚焦那一格取环宽，未聚焦取 0', () => {
    const ringOf = (declared: string): Element =>
      withComputedStyle({
        getPropertyValue: (property: string) =>
          property === FOCUS_RING_WIDTH_PROPERTY ? declared : ''
      })

    // 聚焦：取得到环宽，且**取的就是那个属性的值**（不是某个手抄的常量——写死 2 恰好等于今天的
    // token，故这里用 5 让"手抄 2"当场红）。
    expect(focusRingYieldOf(ringOf('5px'), true), '聚焦的那一格没有让位，焦点框三边会被原生视图遮掉').toBe(5)
    // 未聚焦：即便这个元素身上读得出环宽（:root 继承，永远读得出），也必须是 0。
    expect(
      focusRingYieldOf(ringOf('5px'), false),
      '未聚焦的那一格也让位了——browser 区镶一圈无环的深边（#350 原样）'
    ).toBe(0)
    // 自检：这个判别器在场。如果 fixture 恰好读不出环宽，上面两条会都是 0 而"未聚焦"那条恒真。
    expect(focusRingInsetOf(ringOf('5px')), '判别器缺席：fixture 读不出环宽，上面那对断言无从分辨').toBe(5)
  })

  // 接线由 browser-presentation-registration-recovery 的真实 Stage 和原生 workface-exit 用例验证。
  it('反查 Region 祖先用的选择器就是挂在 Region 上的那个类名', () => {
    const asked: string[] = []
    const region = { nodeType: 1 } as unknown as Element
    const stage = {
      nodeType: 1,
      closest: (selector: string): Element | null => {
        asked.push(selector)
        // 只有正确的选择器才认得出这个祖先——错一个字母就返回 null，正是那个变异的形状。
        return selector === `.${REGION_CLASS}` ? region : null
      }
    } as unknown as Element

    expect(
      regionAncestorOf(stage),
      `问出去的选择器是 ${JSON.stringify(asked)}，选不到 Region 祖先——` +
        '整个求交分支变成死代码，原生视图铺满整格，焦点环三边被物理遮掉（#341 原样）'
    ).toBe(region)
    // 自检：真的问过一次（一次都没问也会让上面在某些实现下"碰巧"通过）。
    expect(asked.length, 'regionAncestorOf 根本没调 closest').toBe(1)
    // 判别器在场：这个替身确实会对错的选择器返回 null，否则上面那条断言无从分辨。
    expect(stage.closest('.something-else'), '判别器缺席：替身对任何选择器都给出祖先').toBeNull()
  })

  it('没有 Region 祖先时如实返回 null，而不是编一个出来', () => {
    // 独立窗口/预览等形态：没有 Region 包着，让位量无从谈起，调用方按原样铺满。这条与上面那条
    // 分开，因为它们各自能坏：上面那条守"认得出祖先"，这条守"认不出时不撒谎"。
    const stage = { nodeType: 1, closest: () => null } as unknown as Element
    expect(regionAncestorOf(stage)).toBeNull()
  })
})

it('workface exit supersedes visible and hidden writes without settling a newer confirmation', async () => {
  const opening = deferred(), hiding = deferred(), returning = deferred()
  const apply = vi.fn().mockReturnValueOnce(opening.promise).mockReturnValueOnce(hiding.promise).mockReturnValueOnce(returning.promise)
  const report = vi.fn(), shown = vi.fn(), confirmed = vi.fn()
  const sync = new LatestBrowserBoundsSynchronizer(apply, report, shown)
  const area = { x: 0, y: 20, width: 600, height: 440 }
  sync.observe(area)
  for (let width = 1; width < 512; width++) sync.observe({ ...area, width })
  sync.observe(null)
  sync.observe(null)
  const current = sync.confirm(area, false).then(confirmed)
  expect(apply.mock.calls).toEqual([[area, undefined], [null, undefined], [area, false]])
  opening.resolve()
  hiding.resolve()
  await Promise.all([opening.promise, hiding.promise])
  expect(shown).not.toHaveBeenCalled()
  expect(confirmed).not.toHaveBeenCalled()
  returning.resolve()
  await current
  expect(confirmed).toHaveBeenCalledOnce()
  expect(shown).toHaveBeenCalledOnce()
  sync.observe(area, false)
  expect(apply).toHaveBeenCalledTimes(3)
  expect(report).not.toHaveBeenCalled()
  sync.dispose()
})

it('[window-return-geometry] forced same-value confirmation waits for the original writer ACK and latest observed geometry', async () => {
  const first = { x: 220, y: 74, width: 960, height: 690 }, later = { ...first, y: 104, height: 660 }
  const ack = deferred(), applied: unknown[] = []
  let hold = false, confirmed = false
  const apply = vi.fn(async (bounds: unknown) => { if (hold) { hold = false; await ack.promise }; applied.push(bounds) })
  const sync = new LatestBrowserBoundsSynchronizer(apply, vi.fn())
  sync.observe(first); await vi.waitFor(() => expect(applied).toEqual([first]))
  hold = true
  const confirmation = sync.confirm(first).then(() => { confirmed = true })
  expect(confirmed).toBe(false); expect(apply).toHaveBeenCalledTimes(2)
  sync.observe(later)
  ack.resolve(); await confirmation
  expect(applied).toEqual([first, first, later]); expect(confirmed).toBe(true)
  sync.dispose()
})
it('[window-return-geometry] failed or retired confirmation cannot claim a geometry ACK', async () => {
  const failed = new Error('Original native write was not acknowledged'), onError = vi.fn()
  const sync = new LatestBrowserBoundsSynchronizer(async () => { throw failed }, onError)
  await expect(sync.confirm({ x: 0, y: 0, width: 10, height: 20 })).rejects.toBe(failed)
  expect(onError).toHaveBeenCalledWith(failed)
  sync.dispose()
  await expect(sync.confirm({ x: 0, y: 0, width: 10, height: 20 })).rejects.toThrow('retired')
})

it('[window-return-geometry] a later confirmation keeps its own ACK after an older observation fails', async () => {
  let fail!: (error: Error) => void
  const first = new Promise<void>((_resolve, reject) => { fail = reject }), issue = new Error('Older observation failed'), onError = vi.fn()
  const apply = vi.fn().mockImplementationOnce(() => first).mockResolvedValue(undefined)
  const sync = new LatestBrowserBoundsSynchronizer(apply, onError)
  sync.observe({ x: 0, y: 0, width: 20, height: 30 })
  const latest = { x: 220, y: 74, width: 960, height: 690 }, confirmation = sync.confirm(latest)
  fail(issue)
  await expect(confirmation).resolves.toBeUndefined()
  expect(onError).toHaveBeenCalledExactlyOnceWith(issue)
  expect(apply).toHaveBeenLastCalledWith(latest, undefined)
  sync.dispose()
})

it('[window-return-geometry] an unknown write ACK invalidates only its geometry cache before the next real observation', async () => {
  const a = { x: 220, y: 74, width: 960, height: 690 }, b = { ...a, y: 104, height: 660 }
  let accepted: unknown = null, loseAck = false
  const issue = new Error('Native write applied but ACK was lost'), apply = vi.fn(async (bounds: unknown) => { accepted = bounds; if (loseAck) { loseAck = false; throw issue } })
  const sync = new LatestBrowserBoundsSynchronizer(apply, vi.fn())
  sync.observe(a); await vi.waitFor(() => expect(accepted).toEqual(a))
  loseAck = true
  await expect(sync.confirm(b)).rejects.toBe(issue)
  expect(accepted).toEqual(b)
  sync.observe(a)
  await vi.waitFor(() => expect(accepted).toEqual(a))
  expect(apply).toHaveBeenCalledTimes(3); sync.dispose()
})
