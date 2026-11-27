import { defineConfig } from 'vitest/config'
import { resolve, relative } from 'node:path'
import { readFileSync, existsSync, appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
const root = resolve(import.meta.dirname, '../../../../..')
const aliases = ['core', 'relay', 'demand'].flatMap(pkg => {
 const manifest = JSON.parse(readFileSync(resolve(root, `packages/${pkg}/package.json`), 'utf8'))
 return Object.entries(manifest.exports).flatMap(([key, value]) => {
  const target = (value as { import: string }).import
  const path = resolve(root, `packages/${pkg}/src/` + target.replace(/^\.\/dist\/(src\/)?/u, '').replace(/\.js$/u, '.ts'))
  const name = `@agentmux/${pkg}` + (key === '.' ? '' : key.slice(1))
  return existsSync(path) ? [{ find: new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'), replacement: path }] : []
 })
})
export default defineConfig({ root, define: { __AGENTMUX_WEB_PREVIEW__: 'true' },
 esbuild: { jsx: 'automatic', jsxImportSource: 'react' },
 resolve: { conditions: ['browser', 'import', 'default'], alias: [...aliases,
  { find: 'react', replacement: resolve(root, 'apps/desktop/node_modules/react') },
  { find: 'react-dom', replacement: resolve(root, 'apps/desktop/node_modules/react-dom') }] },
 ssr: { noExternal: ['@agentmux/client-ui'], resolve: { conditions: ['browser', 'import', 'default'] } },
 cacheDir: resolve(root, '.cache/activity-ruler-range-owning'),
 plugins: [{ name: 'actual-unified-input', enforce: 'pre', transform(code, id) {
  const file = id.split('?')[0]!; if (!file.startsWith(root + '/apps/desktop/src/') && !file.startsWith(root + '/packages/')) return
  const original = code
  if (process.env.AGENTMUX_RULER_RANGE_MUTATION === 'omit-schedule-mark' && file.endsWith('/lib/conversation-ruler.ts')) {
   const anchor = "trigger: record.role === 'message' ? conversationAutomaticTrigger(record.input?.declaredTrigger, record.speaker) : undefined"
   if (code.split(anchor).length !== 2) throw Error('Expected one source of the Schedule mark')
   code = code.replace(anchor, 'trigger: undefined')
  }
  const log = process.env.AGENTMUX_RULER_RANGE_LOADED
  if (log) appendFileSync(log, JSON.stringify({ path: relative(root, file), bytes: Buffer.byteLength(code), sha256: createHash('sha256').update(code).digest('hex'),
   ...(code !== original ? { mutation: 'omit-schedule-mark' } : {}) }) + '\n')
  if (code !== original) return { code, map: null }
 }}],
 test: { include: ['apps/desktop/test/activity-ruler-range.integration.test.tsx'], passWithNoTests: false, fileParallelism: false, testTimeout: 15000,
  globalSetup: [], setupFiles: [], server: { deps: { inline: ['@agentmux/client-ui'] } } }
})
