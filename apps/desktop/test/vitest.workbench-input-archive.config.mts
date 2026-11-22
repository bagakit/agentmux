import { defineConfig } from 'vitest/config'
import base from '../scripts/fixtures/conversation-latest-auto/vitest.owning.config.mts'

const mutations = {
  'read-before-inputs': ['components/SessionMailbox.tsx', "archiveOwner && open && visible && documentVisible && folder === 'user'", 'archiveOwner'],
  'share-source-owner': ['components/AgentSessionComposer.tsx', '{ ownerKey, present: presentQueueEntry }', '{ ownerKey: sessionId, present: presentQueueEntry }'],
  'request-all-history-roles': ['input-history/use-input-history.ts', "kind: 'user-message'", "kind: 'text'"],
  'drop-read-history': ['input-history/use-input-history.ts', 'new Map(current.records.map', 'new Map((cursor ? current.records : []).map'],
  'reparse-history-search': ['input-history/InputHistoryPanel.tsx', '[eligible, searching])', '[eligible, searching, search])'],
  'substring-block': ['input-history/input-history-feed.ts', 'return !Object.hasOwn(rules, phrase) || blockableInputPhrase(record) !== phrase',
    'return !Object.keys(rules).some(rule => phrase.includes(rule)) || !blockableInputPhrase(record)'],
  'erase-retained-provenance': ['input-history/input-history-feed.ts', 'related.find(item => item.moteSource) ?? retained', 'related.find(item => item.moteSource)'],
  'trust-unqualified-adoption': ['input-history/input-history-feed.ts', 'status: group.nativeAdmitted ?', 'status: (group.nativeAdmitted || selected.conversation?.adoptedInput) ?'],
  'expose-agent-alias': ['input-history/input-history-feed.ts', "if (group.author.kind === 'agent') continue", 'if (false) continue'],
  'miscount-shown': ['input-history/InputHistoryPanel.tsx', '{shown} shown · {records.length} loaded', '{matching.length} shown · {records.length} loaded'],
  'omit-cli-archive': ['store.ts', 'messages: [...messages, ...archived.filter(message => !activeIds.has(message.pendingId))]', 'messages'],
} as const
const mutation = process.env.AGENTMUX_INPUT_ARCHIVE_MUTATION
const selected = mutation ? mutations[mutation as keyof typeof mutations] : undefined
if (mutation && !selected) throw Error(`Unknown input archive mutation: ${mutation}`)

export default defineConfig({ ...base, cacheDir: '.tmp/workbench-input-archive-cache',
  plugins: [...base.plugins ?? [], { name: 'workbench-input-archive-mutation', enforce: 'pre', transform(code, id) {
    const source = id.split('?')[0]!
    const store = source.endsWith('/apps/desktop/src/renderer/src/store.ts')
    // Exercise the shipping writer behind the test API, which still uses preview for non-storage calls.
    if (store) code = code.replace('const persistentWorkbenchStorage = __AGENTMUX_WEB_PREVIEW__',
      'const persistentWorkbenchStorage = false')
    if (selected && source.endsWith('/apps/desktop/src/renderer/src/' + selected[0])) {
      const [, original, replacement] = selected
      if (code.split(original).length !== 2) throw Error(`Input archive mutation anchor must occur once: ${mutation}`)
      process.stderr.write('INPUT_ARCHIVE_MUTATION_APPLIED=' + mutation + '\n')
      return code.replace(original, replacement)
    }
    if (store) return code
  } }],
  test: { ...base.test, include: ['apps/desktop/test/workbench-input-archive.test.tsx', 'apps/desktop/test/focus-input-history-*.test.tsx'], maxWorkers: 1, passWithNoTests: false }
})
