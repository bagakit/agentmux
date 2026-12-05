import { readFileSync, readdirSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

/**
 * 样式表现在按表面分成多个文件。契约测试读的是"整张样式表"，而不是某一个文件——
 * 如果它们各自硬编码一条路径，下一次按表面再拆一刀，它们会扫到空内容却全绿。
 *
 * 这里只提供静态扫描范围。每个 CSS 入口按 @import 展开，跨组件的实际顺序由 Vite 构建验证。
 *
 * 使用 fileURLToPath + join，避免 Vite 把 happy-dom 测试里的静态资源 URL 改写为 http:。
 */
const STYLES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'renderer', 'src', 'styles')
const require = createRequire(import.meta.url)

const sourceRoot = dirname(STYLES_DIR)
const index = join(STYLES_DIR, 'index.css')
const cssImport = /@import\s+(['"])([^'"]+\.css)\1\s*;/g

function componentStyleImports(): string[] {
  const imports = new Set<string>()
  for (const name of readdirSync(sourceRoot, { recursive: true, encoding: 'utf8' })) {
    if (!/\.[cm]?[jt]sx?$/.test(name)) continue
    const path = join(sourceRoot, name)
    for (const match of readFileSync(path, 'utf8').matchAll(/import\s+['"]([^'"]+\.css)['"]/g)) {
      const file = stylesheetPath(match[1]!, dirname(path))
      if (file !== index) imports.add(file)
    }
  }
  return [...imports]
}

function indexImports(): string[] {
  const source = stripCssComments(readFileSync(index, 'utf8'))
  const imports = [...source.matchAll(cssImport)].map(match => match[2]!)
  if (!imports.length) throw new Error('index.css 没有可读取的 @import')
  return imports
}

function stylesheetPath(specifier: string, from = STYLES_DIR): string {
  if (isAbsolute(specifier)) return specifier
  // A Source-qualified UI suite reads the very shared style imported by the app, without
  // requiring an unrelated package build or a stale dist copy in an isolated worktree.
  if (specifier.startsWith('@agentmux/client-ui/styles/')) return join(STYLES_DIR, '..', '..', '..', '..', '..', '..', 'packages', 'client-ui', 'src', 'styles', specifier.slice('@agentmux/client-ui/styles/'.length))
  return specifier.startsWith('.') ? join(from, specifier) : require.resolve(specifier)
}

/** Include client theme imports in their real cascade position, not just the outer manifest. */
function importedStyles(file: string, ancestors: string[] = [], visit?: (file: string, text: string) => void): string {
  if (ancestors.includes(file)) throw new Error(`Circular stylesheet import: ${file}`)
  const text = readFileSync(file, 'utf8')
  if (!text.trim()) throw new Error(`Empty stylesheet: ${file}`)
  visit?.(file, text)
  // Locate imports outside comments, preserving original text and offsets for source diagnostics.
  let result = '', offset = 0
  for (const match of stripCssComments(text).matchAll(cssImport)) {
    result += text.slice(offset, match.index) + importedStyles(stylesheetPath(match[2]!, dirname(file)), [...ancestors, file], visit)
    offset = match.index + match[0].length
  }
  return result + text.slice(offset)
}

/**
 * 剥掉 CSS 注释，逐字节换成空格。
 *
 * 判「某条规则在不在场」的断言必须走这里。理由是实测出来的：#409 那道可达性守卫用
 * `/\.<class>[^,{]*\[data-attention/` 判「这个类与这个属性被同一条选择器选中」，而**这条规则的
 * 理由注释里恰好逐字写着那个选择器**——于是把组件的类名整个改掉（`.agent-avatar` → `.agent-glyph`，
 * 界面上再没有任何规则接得住），24 条照旧全绿：正则命中的是注释里的散文，不是规则。
 * 一句解释规则为何存在的注释，反过来成了「规则不存在」的通行证。
 *
 * 换成空格而不是删掉，是为了让行号与列号不动——报 `文件:行号` 的断言还要按剥完的文本定位。
 * stylesheet-organisation.test.ts 里那条 `-var(` 守卫早先自己做过一次同样的事（那次的教训是注释
 * 里的**告诫**会被当成违规），这里把它抽成共用的一处，两个方向的误判就只需要修一次。
 */
export function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
}

/** 静态规则扫描。跨入口覆盖关系须用构建产物或渲染结果验证。 */
export function allStyles(): string {
  return [...componentStyleImports(), index]
    .map(file => importedStyles(file))
    .join('\n')
}

/** One actual client entry, including its imported palette, without asserting the unrelated manifest. */
export function readStyleSheet(specifier: string): string {
  return importedStyles(stylesheetPath(specifier))
}

/** 全部样式文件，剥掉注释——判「规则在不在场」一律用这个，见 `stripCssComments`。 */
export function allStyleRules(): string {
  return stripCssComments(allStyles())
}

/** 每个样式文件的内容，用于逐文件的断言（比如 :root 只能出现在 tokens.css）。 */
export function styleFiles(): Array<{ name: string; specifier: string; text: string }> {
  return [...componentStyleImports(), ...indexImports()].map((name) => ({
    name: basename(stylesheetPath(name)),
    specifier: name,
    text: readFileSync(stylesheetPath(name), 'utf8')
  }))
}

/** Every reachable stylesheet, including a shared entry's own surface imports, once. */
export function allStyleFiles(): Array<{ name: string; text: string }> {
  const files = new Map<string, string>()
  for (const root of [...componentStyleImports(), index]) {
    importedStyles(root, [], (file, text) => files.set(file, text))
  }
  return [...files].map(([file, text]) => ({ name: file, text }))
}
