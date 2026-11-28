import base from './vitest.conversation-unified-consumers.config.mts'
import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

const owner = resolve(import.meta.dirname, '../../../packages/client-ui/src/lib/use-conversation-view.ts')
const desktop = resolve(import.meta.dirname, '../src/renderer/src/lib/session-conversation-window.ts')
const openingMutations = new Map([
  ['ignore-late-binding', ['const pending = view.completeFirstSource(view.snapshot, currentSource, controller.signal)', 'const pending = undefined']],
  ['keep-replaced-opening', ['owner.opening.abort()', 'void 0']],
  ['forget-accepted-binding', ['binding.current.accepted = binding.current.requested', "binding.current.accepted = ''"]],
])
const mutations = new Map([
  ['release-held-supplement', ['(selection.record || supplement) && readOptions.signal', 'selection.record && readOptions.signal']],
  ['revive-settled-read', ['if (current.attempt === attempt) current.inFlight = pending', 'current.inFlight = pending']],
  ['wait-on-empty-return', ['readOptions.sourceSupplement || latestOfAcceptedSource && conversationAwaitingFirstContent(result.snapshot)', 'readOptions.sourceSupplement']],
  ['empty-opening-as-settled', ["gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING' && gap.continuation", "gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING' && !gap.continuation"]],
  ['wait-for-source-discovery', ['const discoverCurrent = !latestOfAcceptedSource &&', 'const discoverCurrent =']],
  ['wait-for-exact-observation', ['(!prior || latestOfAcceptedSource || Boolean(supplement))', '(!prior || Boolean(supplement))']],
])

export default defineConfig({ ...base, cacheDir: '.cache/conversation-return-latest', plugins: [...base.plugins ?? [], {
  name: 'return-to-latest-proof', enforce: 'pre', transform(source, id) {
    const mutation = process.env.AGENTMUX_RETURN_LATEST_MUTATION
    if (!mutation || id.split('?')[0] !== (openingMutations.has(mutation) ? desktop : owner)) return
    const edit = openingMutations.get(mutation) ?? mutations.get(mutation)
    if (!edit || source.split(edit[0]!).length !== 2) throw Error('Missing unique return-to-latest mutation')
    return source.replace(edit[0]!, edit[1]!)
  },
}], test: { ...base.test, include: ['apps/desktop/test/activity-unified-history.integration.test.tsx', 'apps/desktop/test/conversation-latest-auto.integration.test.tsx'],
  testNamePattern: 'returns from evicted history while|keeps the accepted frame while an explicit Current discovers|source opening',
  passWithNoTests: false, fileParallelism: false } })
