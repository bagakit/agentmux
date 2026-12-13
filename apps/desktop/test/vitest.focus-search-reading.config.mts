import { defineConfig } from 'vitest/config'
import source from './vitest.mote-context.config.mts'
import { relative, resolve } from 'node:path'
import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

const components = 'apps/desktop/src/renderer/src/components/'
const history = 'apps/desktop/src/renderer/src/input-history/'
const targets = [components + 'FocusSearchLocations.tsx', history + 'InputHistoryPanel.tsx', history + 'InputHistoryCard.tsx', 'apps/desktop/src/renderer/src/lib/focus-search-presentation.ts', components + 'GlobalFocusSurface.tsx', components + 'useFocusTaskSearch.tsx']
const mutants = {
 'first-location': [targets[0]!, 'onSelect(location)', 'onSelect(result.locations[0]!)'],
 'missing-native-fact': [targets[0]!, '{source.history?.previousNativeHandle ?', '{false ?'],
 'drop-orphan': [targets[1]!, 'localRetainedInputs(drafts, queues, graph)', 'localRetainedInputs(drafts, queues, graph).filter(input => input.target)'],
 'copy-preview': [targets[2]!, 'copyTextToClipboard(original,', 'copyTextToClipboard(presentation.excerpt,'],
 'drop-images': [targets[2]!, 'restoreComposerInput(record.originalText, record.images)', 'restoreComposerInput(record.originalText, undefined)'],
 'wrong-source-host': [targets[3]!, 'focusContextIdentityKey(identity.hostId, sessionId)', "focusContextIdentityKey('local', sessionId)"],
 'ignore-history-visibility': [targets[5]!, 'Boolean(history.result) && !historyHidden', 'Boolean(history.result)']
} as const
const selected = process.env.AGENTMUX_FOCUS_SEARCH_READING_MUTANT as keyof typeof mutants | undefined
if (selected && !mutants[selected]) throw Error('Unknown search reading mutation')
let applied = false
export default defineConfig({ ...source, cacheDir: '.tmp/focus-search-reading-cache',
 plugins: [{ name: 'actual-focus-search-reading-source', enforce: 'pre', transform(original, id) {
  const path = relative(source.root!, id.split('?')[0]!)
  if (!targets.includes(path)) return
  let code = original
  if (selected && path === mutants[selected][0]) {
   const [, before, after] = mutants[selected]
   if (code.split(before).length !== 2) throw Error('Unique actual search reading anchor required')
   code = code.replace(before, after); applied = true; process.stderr.write('MUTATION_APPLIED=' + selected + '\n')
  }
  if (process.env.AGENTMUX_FOCUS_SEARCH_READING_LOADED) appendFileSync(process.env.AGENTMUX_FOCUS_SEARCH_READING_LOADED, JSON.stringify({ path, sourceSHA256: createHash('sha256').update(original).digest('hex'), loadedSHA256: createHash('sha256').update(code).digest('hex'), mutant: code === original ? null : selected }) + '\n')
  if (code !== original) return { code, map: null }
 }, buildEnd() { if (selected && !applied) throw Error('The search reading inverse did not load its actual owner') } }],
 resolve: { ...source.resolve, alias: [
  { find: /^@agentmux\/browser\/(.*)$/, replacement: resolve(source.root!, 'packages/browser/src/$1.ts') },
  ...['index', 'node', 'runtime'].map(entry => ({ find: new RegExp('^@agentmux/capsule' + (entry === 'index' ? '' : '/' + entry) + '$'), replacement: resolve(source.root!, 'packages/capsule/src/' + entry + '.ts') })),
  ...source.resolve!.alias as []
 ] },
 test: { ...source.test, include: ['apps/desktop/test/focus-search-reading.test.tsx', 'apps/desktop/test/focus-search.test.tsx'], setupFiles: [], globalSetup: [], maxWorkers: 1, fileParallelism: false, passWithNoTests: false }
})
