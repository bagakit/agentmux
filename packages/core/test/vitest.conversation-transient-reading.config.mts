import { defineConfig } from 'vitest/config'
import { appendFileSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { isAbsolute, relative, resolve } from 'node:path'
import base from './vitest.conversation-native-source-integrity.config.mts'
import { candidateModule, candidateResolve } from '../../../apps/desktop/scripts/candidate-package-resolve.mjs'

const root = resolve(import.meta.dirname, '../../..')
const mutations: Record<string, { owner: string; from: string; to: string }> = {
  'refuse-queued-history-continuation': { owner: 'packages/core/src/client.ts',
    from: "if (providerBusy && purpose !== 'conversation') {", to: 'if (providerBusy) {' },
  'admit-background-to-interactive': { owner: 'packages/core/src/client.ts',
    from: "input.background ? 'ordinary' : 'interactive'", to: "'interactive'" },
  'serialize-interactive-with-ordinary': { owner: 'packages/core/src/client.ts',
    from: "return this.ordinaryProviderReadCount() < PROVIDER_READ_MAX_CONCURRENT ||\n      (priority === 'interactive' && !this.interactiveProviderRead)",
    to: 'return this.ordinaryProviderReadCount() < PROVIDER_READ_MAX_CONCURRENT' },
  'admit-interactive-to-ordinary-first': { owner: 'packages/core/src/client.ts',
    from: "if (priority === 'interactive' && !this.interactiveProviderRead) this.interactiveProviderRead = controller",
    to: 'if (this.ordinaryProviderReadCount() >= PROVIDER_READ_MAX_CONCURRENT) this.interactiveProviderRead = controller' },
  'release-aborted-provider-permit': { owner: 'packages/core/src/client.ts',
    from: 'if (currentRead) void currentRead.then(release, release)',
    to: 'if (currentRead && !controller.signal.aborted) void currentRead.then(release, release)' },
  'reuse-carrier-cancellation-for-inspect': { owner: 'packages/core/src/public-rpc-service.ts',
    from: "method === 'agent.conversation.inspect' ? context.openingSignal ?? context.signal : context.signal", to: 'context.signal' },
  'join-all-opening-sources': { owner: 'packages/core/src/conversation-reader.ts',
    from: 'const first = await Promise.race(watched)', to: 'const first = (await Promise.all(watched))[0]!' },
  'omit-late-opening-wakeup': { owner: 'packages/core/src/conversation-reader.ts',
    from: 'for (const notify of pending.listeners) notify()', to: 'pending.listeners.clear()' },
  'repeat-accepted-opening-bodies': { owner: 'packages/core/src/conversation-reader.ts',
    from: "(same(frontier.scope, state.scope) || mode === 'changes' && late)", to: 'same(frontier.scope, state.scope)' },
  'retain-prior-intent-on-earlier-adoption': { owner: 'packages/client-ui/src/lib/use-conversation-view.ts',
    from: 'current.attempt.background = false\n      current.intent++', to: 'current.attempt.background = false' },
  'omit-active-transient-binding': { owner: 'packages/core/src/client.ts',
    from: 'const active = this.activeNativeHistoryBinding(agentSessionId, source)', to: 'const active = undefined' },
  'omit-view-watch-source-qualification': { owner: 'packages/core/src/client.ts',
    from: 'const reuse = exact && current?.providerId === exact.providerId && current.nativeSessionId === exact.nativeSessionId ? currentKey : undefined',
    to: 'const reuse = exact ? currentKey : undefined' },
  'skip-current-acquisition-after-prior': { owner: 'packages/client-ui/src/lib/use-conversation-view.ts',
    from: "if (kind === 'latest' && !request.nativeSource && !request.record && !request.anchor) {",
    to: "if (kind === 'latest' && !prior && !request.nativeSource && !request.record && !request.anchor) {" },
  'retain-recovered-source-error': { owner: 'packages/client-ui/src/lib/use-conversation-view.ts',
    from: 'failures.delete(conversationSourceKey(observation.source))', to: '' }
}
const selected = process.env.AGENTMUX_TRANSIENT_READING_MUTATION ?? ''
if (selected && !Object.hasOwn(mutations, selected)) throw new Error('Unknown transient reading mutation: ' + selected)

const conditions = ['module', 'node', 'import', 'default']
export default defineConfig({ ...base, root, cacheDir: resolve(root, '.cache/conversation-transient-reading-' + (selected || 'positive')),
  resolve: { ...base.resolve, conditions, alias: [
    // The packaged headless dependency loads a generated sibling next to its export.
    { find: '@agentmux/terminal-semantics/headless', replacement: candidateResolve(root, '@agentmux/terminal-semantics/headless') },
    ...(Array.isArray(base.resolve?.alias) ? base.resolve.alias : [])
  ] }, ssr: { ...base.ssr, resolve: { ...base.ssr?.resolve, conditions } },
  plugins: [...base.plugins ?? [], { name: 'original-transient-reading-inputs', enforce: 'pre', transform(source, id) {
    const file = id.split('?')[0]!
    if (!isAbsolute(file)) return
    const actual = candidateModule(root, file)
    if (!actual.startsWith(root + '/') || actual.includes('/node_modules/')) return
    const path = relative(root, actual), mutation = selected ? mutations[selected] : undefined
    const query = id.includes('?') ? id.slice(id.indexOf('?')) : ''
    const kind = !query && /\.(?:[cm]?[jt]sx?)$/u.test(path) ? 'module' : 'resource'
    const applied = kind === 'module' && mutation?.owner === path
    let loaded = source
    if (mutation && applied) {
      if (source.split(mutation.from).length !== 2) throw new Error('Transient mutation requires one exact original owner site: ' + selected)
      loaded = source.replace(mutation.from, mutation.to)
    }
    if (process.env.AGENTMUX_TRANSIENT_READING_LOADED) {
      const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
      appendFileSync(process.env.AGENTMUX_TRANSIENT_READING_LOADED, JSON.stringify({ path, kind, query, fileSHA256: sha(readFileSync(actual)),
        originalSHA256: sha(source), loadedSHA256: sha(loaded), mutation: applied ? selected : null }) + '\n')
    }
    return applied ? loaded : undefined
  } }],
  test: { ...base.test, pool: 'threads', include: ['packages/core/test/conversation-native-source-integrity.test.ts',
    'packages/core/test/conversation-transient-public-reading.test.ts', 'packages/core/test/conversation-independent-opening.test.ts',
    'packages/core/test/conversation-background-reading.test.ts', 'packages/core/test/session-history.test.ts',
    'packages/connectors/test/core-conversation-port.test.ts',
    'apps/desktop/test/transient-history-source-recovery.integration.test.tsx', 'apps/desktop/test/focus-source-recap-release.test.ts'],
    fileParallelism: false, maxWorkers: 1, passWithNoTests: false } })
