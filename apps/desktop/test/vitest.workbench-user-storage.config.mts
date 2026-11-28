import { defineConfig } from 'vitest/config'
import base from './vitest.mote-context.config.mts'
import { relative, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../../..')
const mutation = process.env.AGENTMUX_USER_STORAGE_MUTATION
const queueMutations: Record<string, [string, string]> = {
  'encode-cold-queue': ['JSON.stringify({ ...replacement, inputQueueDelta })', 'JSON.stringify({ ...replacement, state: submitted.state, inputQueueDelta })'],
  'drop-uncertain-queue': ['clearing ? new Map() : uncertainInputs)', 'new Map())'],
  'forget-archived-baseline': ['confirmedQueues = withoutArchivedInputs(queues, evictions)', 'confirmedQueues = queues']
}
export default defineConfig({ ...base,
  cacheDir: resolve(root, '.tmp/workbench-user-storage-cache-' + (mutation ?? 'candidate')),
  plugins: [...base.plugins ?? [], { name: 'native-user-storage-consumer', enforce: 'pre', transform(source, id) {
    const file = relative(root, id.split('?')[0]!)
    if (['apps/desktop/src/renderer/src/lib/desktop-user-state.ts', 'apps/desktop/src/renderer/src/lib/launcher-state.ts'].includes(file)) return { code: source.replaceAll('__AGENTMUX_WEB_PREVIEW__', 'false'), map: null }
    if (file === 'apps/desktop/src/renderer/src/store.ts') {
      source = source.replaceAll('__AGENTMUX_WEB_PREVIEW__', 'false')
      if (mutation === 'disconnect-native') {
        const anchor = ': nativeWorkbenchStorage'
        if (source.split(anchor).length !== 2) throw Error('Missing native storage consumer mutation anchor')
        source = source.replace(anchor, ': createBatchedPersistentStorage<PersistedAppState>(nonBrowserWorkbenchStorage)')
      }
      if (mutation === 'omit-client-save') {
        const anchor = '    clientStateWritten = true'
        if (source.split(anchor).length !== 2) throw Error('Missing native public save receipt mutation anchor')
        source = source.replace(anchor, '    clientStateWritten = false')
      }
      if (mutation === 'open-before-recovery-projection') {
        const anchor = '        if (warning) throw warning\n        openPersistWrites()'
        if (source.split(anchor).length !== 2) throw Error('Missing original workbench recovery admission mutation anchor')
        source = source.replace(anchor, '        openPersistWrites()\n        if (warning) throw warning')
      }
      if (mutation === 'bootstrap-shell-before-recovery') {
        const anchor = ' && (!persistWarning || ownedSpatial.current)'
        if (source.split(anchor).length !== 2) throw Error('Missing unread legacy workbench seed mutation anchor')
        source = source.replace(anchor, '')
      }
      if (mutation === 'recover-closed-tab') {
        const anchor = '    if (tabs[tabId] || removed?.has(tabId)) continue'
        if (source.split(anchor).length !== 2) throw Error('Missing original workbench close evidence mutation anchor')
        source = source.replace(anchor, '    if (tabs[tabId]) continue')
      }
      return { code: source, map: null }
    }
    if (mutation === 'checkpoint-waits-for-drain' && file === 'apps/desktop/src/renderer/src/lib/persisted-ui-writer.ts') {
      const anchor = '      return receipt'
      if (source.split(anchor).length !== 2) throw Error('Missing exact checkpoint receipt mutation anchor')
      return { code: source.replace(anchor, '      return receipt.then(() => flush())'), map: null }
    }
    if (mutation === 'drop-newer-input' && file === 'apps/desktop/src/renderer/src/lib/persisted-ui-writer.ts') {
      const anchor = 'pending.get(name) === value'
      if (source.split(anchor).length !== 2) throw Error('Missing late ACK mutation anchor')
      return { code: source.replace(anchor, 'true'), map: null }
    }
    if (mutation === 'expose-archive-receipt' && file === 'apps/desktop/src/main/workbench-user-state.ts') {
      const anchor = 'this.observation.lastConfirmedWrite = confirmation'
      if (source.split(anchor).length !== 2) throw Error('Missing archive diagnostic receipt mutation anchor')
      return { code: source.replace(anchor, 'this.observation.lastConfirmedWrite = receipt'), map: null }
    }
    const queueMutation = mutation && queueMutations[mutation]
    if (queueMutation && file === 'apps/desktop/src/renderer/src/lib/workbench-user-storage.ts') {
      const [anchor, replacement] = queueMutation
      if (source.split(anchor).length !== 2) throw Error('Missing queue delta mutation anchor')
      return { code: source.replace(anchor, replacement), map: null }
    }
    if (mutation === 'bypass-atomic-import' && file === 'apps/desktop/src/renderer/src/lib/workbench-user-storage.ts') {
      const anchor = 'const imported = await port.importWorkbenchState(held)'
      if (source.split(anchor).length !== 2) throw Error('Missing atomic native import mutation anchor')
      return { code: source.replace(anchor, 'await port.writeWorkbenchState(held)\n      const imported = held'), map: null }
    }
    if (mutation === 'drop-clear-barrier' && file === 'apps/desktop/src/renderer/src/lib/persisted-ui-writer.ts') {
      const anchor = 'if (!removals.has(entry[0]))'
      if (source.split(anchor).length !== 2) throw Error('Missing per-key clear barrier mutation anchor')
      return { code: source.replace(anchor, 'if (true)'), map: null }
    }
  } }],
  test: { ...base.test, include: ['apps/desktop/test/workbench-user-storage.test.ts', 'apps/desktop/test/workbench-user-state-consumer.test.ts'],
    passWithNoTests: false }
})
