import fs from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { resolve, relative, join, extname, basename } from 'node:path'

export const root = resolve(import.meta.dirname, '../../../..')
export const sourceRoots = ['packages/client-ui/src', 'packages/editor-extensions/src', 'apps/desktop/src/renderer/src', 'apps/desktop/src/shared', 'apps/mobile/src']
const source = import.meta.dirname
const sha = value => createHash('sha256').update(value).digest('hex')

// Both live development and immutable builds project this same catalog.
export async function createReviewCatalog({ getSemanticIconCatalog, ICON_GLYPHS, AUTHORED_ICON_GLYPH_IDS, NATIVE_ICON_PROJECTIONS, NATIVE_ICON_IMAGES }, { context } = {}) {
  const metadata = getSemanticIconCatalog()
  if (!metadata.icons.length || !metadata.glyphs.length) throw new Error('The shared icon catalog must be nonempty.')
  const prior = context ? JSON.parse(await fs.readFile(resolve(root, context), 'utf8')) : { roles: [] }
  const annotations = new Map(prior.roles.map(role => [role.id, role]))
  const contextNames = JSON.parse(await fs.readFile(join(source, 'context-labels.json'), 'utf8'))
  const categoryLabels = { all: '全部用途', status: '状态与反馈', action: '通用操作', object: '空间与对象', navigation: '页面与历史导航', layout: '布局与分割', editor: '编辑器', file: '文件类型', conversation: '对话与输入', drawing: '截图与标注', space: '空间外观', toolkit: 'Toolkit 外观', control: '原生控件', avatar: '头像与徽章', appearance: '外观设置', git: 'Git 与变更', note: '笔记与引用' }
  const family = { 'status.working': '正在工作／产出', 'status.streaming': '内容正在流入', 'status.browser-running': '浏览器正在执行操作', 'object.activity': '历史工作记录' }
  const ownerPath = 'packages/client-ui/src/theme/icon-catalog.ts'
  const owner = await fs.readFile(join(root, ownerPath), 'utf8')
  const references = new Map(metadata.icons.map(icon => [icon.id, []]))
  const rolePattern = new RegExp(`(?<![\\w.-])(?:${metadata.icons.map(icon => icon.id.replaceAll('.', '\\.')).join('|')})(?![\\w.-])`, 'g')
  // The file classifier is a consumer inside the theme package. Scanning
  // definitions and presets as usages would make every meaning appear used.
  const themeRoot = 'packages/client-ui/src/theme'
  const fileTypes = themeRoot + '/file-type-icons.ts'
  const nativeSource = themeRoot + '/icon-native.ts'
  const projections = Object.entries({ ...NATIVE_ICON_PROJECTIONS, ...NATIVE_ICON_IMAGES })
  async function scan(directory) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const file = join(directory, entry.name), path = relative(root, file).replaceAll('\\', '/')
      if (entry.isDirectory()) { await scan(file); continue }
      if (!['.ts', '.tsx', '.css'].includes(extname(file)) || path.endsWith('/index.ts')) continue
      if (path.startsWith(themeRoot + '/') && path !== fileTypes) continue
      const text = await fs.readFile(file, 'utf8')
      const lines = text.split('\n')
      function record(id, index, kind) {
        const line = text.slice(0, index).split('\n').length
        references.get(id).push({ file: path, line, kind, excerpt: lines[line - 1].trim().slice(0, 220) })
      }
      const seen = new Set()
      for (const match of text.matchAll(rolePattern)) {
        if (seen.has(match[0])) continue
        seen.add(match[0])
        record(match[0], match.index, 'literal')
      }
      for (const match of text.matchAll(/`(status\.(?:toolkit-|observation-|prompt-|presence-)?|conversation\.reference-)\$\{/g)) {
        for (const id of references.keys()) {
          if (id.startsWith(match[1]) && !seen.has(id)) record(id, match.index, 'dynamic')
        }
      }
      if (entry.name.endsWith('.css')) {
        for (const [property, id] of projections) {
          const index = text.indexOf(property)
          if (index >= 0 && references.has(id)) record(id, index, 'native')
        }
      }
    }
  }
  for (const directory of sourceRoots) await scan(join(root, directory))
  const roles = metadata.icons.map(icon => {
    const position = owner.indexOf(`'${icon.id}'`), sources = references.get(icon.id)
    const confirmedRefs=sources.filter(ref=>ref.kind!=='dynamic')
    const contexts = [...new Set(confirmedRefs.map(ref => contextNames[basename(ref.file, extname(ref.file))]).filter(Boolean))]
    return { id: icon.id, label: icon.label, description: icon.description, glyph: icon.defaultGlyph, category: icon.groupId,
      meaning: family[icon.id] ?? annotations.get(icon.id)?.meaning ?? icon.label,
      feature: contexts.length ? contexts.slice(0, 3).join('、') : confirmedRefs.length ? metadata.groups.find(group => group.id === icon.groupId).description : sources.length ? '动态前缀候选 · 需核对具体语义' : '目录登记 · 本次静态扫描未发现具体消费',
      definition: { file: ownerPath, line: owner.slice(0, position).split('\n').length }, sources,
      provenance: { geometry: 'shared_owner', meaning: 'review_annotation', feature: confirmedRefs.length ? 'source_scan' : sources.length ? 'dynamic_candidates' : 'catalog_only' } }
  })
  const sourceFiles = {}
  for (const path of [ownerPath, fileTypes, nativeSource, themeRoot + '/icon-glyphs.ts', themeRoot + '/icon-authored.ts', themeRoot + '/icon-catalog-metadata.ts']) {
    sourceFiles[path] = sha(await fs.readFile(join(root, path)))
  }
  const customGlyphs = [...AUTHORED_ICON_GLYPH_IDS]
  const catalog = { format: 'agentmux.icon-catalog.v1', pageId: 'agentmux-icon-matrix', snapshot: sha(JSON.stringify([sourceFiles, roles])),
    generatedAt: new Date().toISOString(), head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    categories: [{ id: 'all', label: categoryLabels.all }, ...metadata.groups.map(group => ({ id: group.id, label: categoryLabels[group.id] ?? group.label }))],
    roles, customGlyphs, sourceFiles, glyphCount: Object.keys(ICON_GLYPHS).length,
    scanScope: {
      roots: sourceRoots, extensions: ['.ts', '.tsx', '.css'], excluded: [themeRoot + ' except ' + fileTypes, 'index.ts'],
      nativeSource, dynamic: 'Prefix candidates only; exact targets are not resolved and do not prove actual consumer coverage.'
    }
  }
  
  return catalog
}
