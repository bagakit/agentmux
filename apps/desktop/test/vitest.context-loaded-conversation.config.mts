import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { candidateResolve } from '../scripts/candidate-package-resolve.mjs'
import { defineConfig } from 'vitest/config'
import base from '../../../vitest.config'

const root = resolve(import.meta.dirname, '../../..')
const candidateModules = new Map<string, string>()
const mutations = {
  disclosure: ['AgentSessionComposer.tsx', "conversation={session?.kind === 'agent' ? session.control : undefined}", 'conversation={undefined}'],
  identity: ['ActivityView.tsx', 'locateLoadedRecord(entry.sourceKey, current, true, entry.reference)', 'locateLoadedRecord(conversationMessageSourceKey(sessionId, { ...entry.reference.source, recordId: "reply-one" })!, current)'],
  privacy: ['loaded-conversation-prose.tsx', 'if (excludesReadingText(element) || element.matches(excluded))', 'if (false)'],
  disclosureBody: ['loaded-conversation-prose.tsx', 'details:not(.md-details)', 'details']
} as const

export default defineConfig({
  ...base,
  root,
  resolve: { ...base.resolve, conditions: ['browser', 'node'] },
  plugins: [{
    name: 'loaded-conversation-mutation',
    enforce: 'pre',
    resolveId(specifier) {
      if (!specifier.startsWith('@agentmux/')) return
      const known = candidateModules.get(specifier)
      if (known) return known
      const file = candidateResolve(root, specifier, { browser: true, source: !specifier.startsWith('@agentmux/terminal-semantics') })
      candidateModules.set(specifier, file)
      return file
    },
    transform(source, id) {
      const mode = process.env.AGENTMUX_LOADED_PROSE_MUTATION as keyof typeof mutations | undefined
      if (!mode) return
      assert.ok(mutations[mode], 'Unknown mutation')
      const [name, expected, replacement] = mutations[mode]
      if (!id.split('?')[0]?.endsWith('/' + name)) return
      assert.equal(source.split(expected).length, 2, 'The actual product mutation has one target')
      const hits = process.env.AGENTMUX_LOADED_PROSE_HITS
      if (hits) appendFileSync(hits, relative(process.cwd(), id) + '\n')
      return { code: source.replace(expected, replacement), map: null }
    }
  }],
  test: { ...base.test, include: ['apps/desktop/test/context-loaded-conversation.integration.test.tsx'], fileParallelism: false, passWithNoTests: false }
})
