import { readFileSync, readdirSync } from 'node:fs'
import { basename, isAbsolute, normalize, resolve, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { clearsSemanticHues } from '../src/renderer/src/lib/conversation-avatar-color.js'
import { allStyles, allStyleRules, allStyleFiles, stripCssComments } from './helpers/styles.js'

/** Only the final compound selector owns declarations; an ancestor :root merely reads appearance. */
function definesRootProperties(css: string): boolean {
  const code = stripCssComments(css)
  return [...code.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].some(match =>
    /--[\w-]+\s*:/u.test(match[2]!) && match[1]!.split(',').some(selector => {
      const compounds = selector.replace(/\[[^\]]*\]/gu, '[attr]').replace(/\([^)]*\)/gu, '').trim().split(/[\s>+~]+/u)
      return /:root\b/u.test(compounds.at(-1) ?? '')
    }))
}

describe('样式表的组织', () => {
  const root = resolve(import.meta.dirname, '../src/renderer')
  const desktop = resolve(root, 'src') + sep
  const shared = resolve(root, '../../../../packages/client-ui/src/styles')
  const files = allStyleFiles().filter(file => file.name.startsWith(desktop) || file.name.startsWith(shared + sep))

  it('实际工作台入口可达全部 Desktop 样式，扫描范围与 Vite 一致，启动页的居中规则在基础外边距之后', async () => {
    const { build } = await import('vite')
    const loaded = new Set<string>()
    // Exercise the real HTML, dynamic imports and CSS plugin. JS dependencies stay external.
    const output = await build({
      root, configFile: false, logLevel: 'error',
      worker: { format: 'es' },
      resolve: { alias: { '@agentmux/client-ui/styles': shared } },
      plugins: [{
        name: 'observe-styles',
        generateBundle() {
          for (const file of this.getWatchFiles()) {
            const path = normalize(file)
            if (path.endsWith('.css') && (path.startsWith(desktop) || path.startsWith(shared + sep))) loaded.add(path)
          }
        }
      }],
      build: {
        write: false, minify: false, cssMinify: false, cssCodeSplit: false,
        rollupOptions: {
          input: resolve(root, 'index.html'),
          external: id => !isAbsolute(id) && !id.startsWith('.') && !id.startsWith('\0') && !id.endsWith('.css')
        }
      }
    })
    const local = readdirSync(desktop, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('.css'))
    expect(local.length).toBeGreaterThan(0)
    expect(local.filter(name => !loaded.has(resolve(desktop, name)))).toEqual([])
    expect(loaded).toEqual(new Set(files.map(file => file.name)))

    if (!('output' in output)) throw new Error('Expected one renderer build')
    const css = output.output.flatMap(asset => asset.type === 'asset' && asset.fileName.endsWith('.css') ? [String(asset.source)] : [])
    expect(css).toHaveLength(1)
    const rules = stripCssComments(css[0]!)
    const base = rules.search(/(?:^|})\s*\.composer\s*\{[^}]*\bmargin\s*:/)
    expect(base).toBeGreaterThanOrEqual(0)
    expect(rules.search(/(?:^|})\s*\.launcher-composer\s*\{[^}]*margin-inline\s*:\s*auto/)).toBeGreaterThan(base)
  }, 60_000)

  it('Desktop 主题适配只在 tokens.css 定义，共享 palette 由该入口引入', () => {
    expect(files.length).toBeGreaterThan(1)
    const rootDefinitions = files.filter(file => file.name.startsWith(desktop) && definesRootProperties(file.text)).map(file => basename(file.name))
    expect(rootDefinitions.length).toBeGreaterThan(0)
    expect([...new Set(rootDefinitions)]).toEqual(['tokens.css'])
    expect(files.find(file => file.name === resolve(desktop, 'styles/tokens.css'))?.text).toMatch(/@import\s+['"]@agentmux\/client-ui\/styles\/palette\.css['"]/)
  })

  it('root-value ownership rejects another global table and accepts appearance on a descendant', () => {
    expect(definesRootProperties(':root[data-appearance="light"] { --surface-0: white; }')).toBe(true)
    expect(definesRootProperties('html:root[data-theme="mint"], :root { --surface-0: white; }')).toBe(true)
    expect(definesRootProperties(':root[data-appearance="light"] .map { --map-ground: white; }')).toBe(false)
    expect(definesRootProperties(':root[data-appearance="light"] [data-state] { --wash: white; }')).toBe(false)
    expect(definesRootProperties(':root[data-theme="mint"] > .map { --map-ground: white; }')).toBe(false)
    expect(definesRootProperties(':root[data-appearance="light"] .map { color: var(--text); }')).toBe(false)
  })

  it('单文件不超过 400 行——超出的按表面继续拆，不靠注释分节假装分层', () => {
    expect(files.length).toBeGreaterThan(0)
    const oversized = files
      .map(({ name, text }) => ({ name, lines: text.trimEnd().split('\n').length }))
      .filter(({ lines }) => lines > 400)
    expect(oversized.map(({ name, lines }) => `${name} 有 ${lines} 行`)).toEqual([])
  })

  it('没有被浏览器静默丢弃的声明——`-var(...)` 不是合法 CSS', () => {
    // 这条守的是一整类**不会有任何东西变红**的错误：写 `margin-top:-var(--sp-2)` 想表达"负一个
    // 尺度令牌"，但 CSS 里减号不能这样前置到 var() 上，整条声明会被解析器直接丢掉——没有控制台
    // 报错、没有 lint、没有行为测试会红，页面只是悄悄少了一条规则。
    //
    // 实测过一次真实后果：`.activity-ruler__tick`/`__band` 用 `top:50%` + 负 margin-top 做垂直
    // 居中，声明被丢弃后负 margin 归零，每根 tick 都比中线低半个身位。全表当时有 7 处。
    //
    // 正确写法是 `calc(-1 * var(--sp-N))`，或者干脆用不依赖高度的 `translate` 做居中。这条断言
    // 报出每一处的文件与行号，因为一处一处地找是这类 bug 唯一的排查方式。
    const offenders: string[] = []
    expect(files.length).toBeGreaterThan(0)
    for (const { name, text } of files) {
      // 注释里出现 `-var(` 通常正是在**告诫**别这么写（selector.css 就有一句），那不是声明，
      // 报出来会把一句正确的提醒变成红灯。所以先剥注释，只在真声明上找。剥注释也顺带避免
      // 「注释里写了个反例」与「代码里真写错」在报告里长得一样。
      const code = text.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
      code.split('\n').forEach((line, index) => {
        // 只找减号紧贴 var( 的写法。`calc(-1 * var(...))` 与 `--custom-prop: value` 都不匹配。
        if (/(?<![\w)])-var\(/.test(line)) offenders.push(`${name}:${index + 1}`)
      })
    }
    expect(offenders).toEqual([])
  })

  it('共用坐标框的承重声明——删掉它们不会报错，只会让两条轴悄悄与刻度错位', () => {
    // Identity marks and ticks must resolve percentages against the same full-width coordinate box.
    // Keep this tied to the current Grid parent and marker-height token, including imported sheets.
    const css = allStyleRules()
    const ruleOf = (selector: string): string => {
      const escaped = selector.replace(/[.[\]]/g, '\\$&')
      const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css)
      expect(match, `${selector} 的规则不见了`).not.toBeNull()
      return match![1]!
    }

    // The current ruler uses Grid: the coordinate stack spans both columns below its summary.
    // It is not a flex item, so adding flex: 1 here would not prove its actual width.
    expect(ruleOf('.activity-ruler')).toMatch(/display:\s*grid/u)
    expect(ruleOf('.activity-ruler')).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto/u)
    const stack = ruleOf('.activity-ruler__stack')
    expect(stack).toMatch(/grid-row:\s*2\b/u)
    expect(stack).toMatch(/grid-column:\s*1\s*\/\s*-1/u)
    expect(stack).toMatch(/min-width:\s*0\b/u)
    // 每条轴：它是每枚标记 `left: N%` 解析的那个包含块，所以必须自己建立定位上下文；高度读取共享 marker token，随同一密度定义变化。
    const axis = ruleOf('.conversation-axis')
    expect(axis).toMatch(/position:\s*relative/)
    expect(axis).toMatch(/height:\s*var\(--timeline-marker-height\)/)
    // 标记：`translate(-50%, -50%)` 的两半各有承重理由——横向把中心（而非左边缘）拉到它所指的刻度
    // 上，纵向让命中区能在不移动头像的前提下变大。少任何一半都会让整条轴系统性偏移半个头像。
    const mark = ruleOf('.conversation-axis__mark')
    expect(mark).toMatch(/position:\s*absolute/)
    expect(mark).toMatch(/transform:\s*translate\(-50%,\s*-50%\)/)
  })

  it('身份色的 CSS 兜底值也要让开语义色——它是唯一不经过派生函数的那个色相', () => {
    // Inline swatches and marks may share a property. Inspect every fallback, including those
    // declared separately from a consumer. The Settings render test checks the actual inline values.
    const css = files.map(file => stripCssComments(file.text)).join('\n')
    const hues = new Set([...css.matchAll(/hsl\(\s*var\(\s*(--[\w-]+hue)\s*\)/g)].map(match => match[1]!))
    expect(hues.size).toBeGreaterThan(0)
    for (const property of hues) {
      const defaults = [...css.matchAll(new RegExp(`${property}\\s*:\\s*([^;}]+)`, 'g'))]
      expect(defaults.length, property).toBeGreaterThan(0)
      for (const declaration of defaults) {
        const hue = Number(declaration[1])
        expect(Number.isFinite(hue) && clearsSemanticHues(hue), declaration[0]).toBe(true)
      }
    }
  })

  it('全表拼起来仍是可扫描的一张表，契约测试因此不会扫到空内容', () => {
    const styles = allStyles()
    expect(styles.length).toBeGreaterThan(100_000)
    // 抽查几个分属不同文件的表面，证明拼接确实覆盖了全部而不是只读到第一个文件。
    expect(styles).toContain('--fs-body')          // tokens
    expect(styles).toContain('.status__dot')       // chrome
    expect(styles).toContain('.workspace-topic-item')  // dock
    expect(styles).toContain('.pane-body__region')     // workbench
    expect(styles).toContain('.activity-ruler')        // activity
  })

  /**
   * 没有测试硬编码某个样式文件的路径。
   *
   * 上一条证明「整张表拼得起来」，这条证明**大家真的在读它**。判据的理由是实测出来的：
   * `agent-roster-surface.test.tsx` 判「压力两档解析到不同颜色」，来源写死 `overlays.css`；
   * 那三块面因 400 行上限被拆进 `agent-panels.css` 的当场，它红了——而**红是运气好**。
   * 规则搬走、断言恰好不再覆盖到它时，扫描面变空，测试安安静静全绿（见 docs/testing/strategy.md「任务验收与假绿防护」）。
   *
   * 房规写在 docs/design/presentation/shared-rules.md《样式表的组织》，这里把它变成会响的东西。
   * 判据按**文件**报，因为一处一处地改是唯一的修法：把 `readFileSync('…/styles/x.css')` 换成
   * `allStyles()`（helpers/styles.js）。
   */
  it('没有测试硬编码单个样式文件——按表面再拆一刀时它们会失守', () => {
    const testDir = new URL('../test/', import.meta.url)
    const names = readdirSync(testDir).filter((name) => /\.tsx?$/.test(name))
    // 扫描面自检：目录读空或后缀写错时，下面的循环一条不跑、这条恒绿。
    expect(names.length, 'test 目录扫出来是空的——这条判据什么都没检查').toBeGreaterThan(100)

    const offenders: string[] = []
    for (const name of names) {
      const text = readFileSync(new URL(name, testDir), 'utf8')
      // 只认**读文件**的那种引用。注释里提一句 `styles/agent.css 提供了这条规则` 是在说明依赖，
      // 不是在读它（agent-interaction-card.test.tsx 就有这么一句），按它报错是误伤。
      const reads = text.match(/readFileSync\(\s*new URL\(\s*'[^']*styles\/[a-z-]+\.css'/g) ?? []
      if (reads.length > 0) offenders.push(`${name}（${reads.length} 处）`)
    }
    expect(
      offenders,
      `这些测试从单个样式文件读规则，按表面再拆一刀就会失守——改用 allStyles()：\n${offenders.join('\n')}`
    ).toEqual([])
  })
})
