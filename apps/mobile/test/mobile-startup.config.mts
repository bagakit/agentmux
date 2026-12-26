import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import base from './mobile-web.config.mts'

const root = resolve(import.meta.dirname, '../../..'), mutant = process.env.MOBILE_STARTUP_MUTANT, trace = process.env.MOBILE_STARTUP_TRACE
const connection = 'apps/mobile/src/connection/MobileConnectionRoot.tsx'
const standalone = 'apps/mobile/src/standalone.tsx', startup = 'apps/mobile/src/recovery/startup-workface.ts'
const variants: Record<string, { file?: string; before: string; after: string; target: string }> = {
  'cache-question-payload': { file: 'apps/mobile/src/conversation/OfflineConversation.tsx', before: 'item.questionDiagnostic || ', after: '', target: '^opens the original conversation offline' },
  'ignore-session-on-reopen': { file: 'apps/mobile/src/recovery/offline-reading.ts', before: 'JSON.stringify([scope, key])', after: 'scope', target: '^opens the original conversation offline' },
  'remember-failed-import': { file: 'apps/mobile/src/connection/module-download.ts', before: 'pending = undefined', after: 'void 0', target: '^recovers the interrupted conversation import' },
  'ignore-editor-recovery': { file: 'apps/mobile/src/conversation/mobile-editor.tsx', before: 'useModuleRecovery(!busy, retry)', after: 'useModuleRecovery(false, retry)', target: '^recovers the interrupted editor import' },
  'standalone-awaits-client': { file: standalone, before: 'if (startup?.conversation)', after: 'await client; if (startup?.conversation)', target: '^standalone starts paged' },
  'standalone-loads-every-editor': { file: standalone, before: 'if (startup?.conversation)', after: 'if (true)', target: '^standalone skips speculative content on an empty' },
  'standalone-stale-record': { file: startup, before: 'this.bytes === bytes ? this.decoded', after: 'true ? this.decoded', target: '^standalone never trusts' },
  'standalone-double-decode': { file: startup, before: 'this.bytes === bytes ? this.decoded', after: 'false ? this.decoded', target: '^standalone starts paged' },
  'standalone-reads-update': { file: startup, before: 'if (location.hash) return', after: 'if (false) return', target: '^actual standalone waits' },
  'connection-awaits-product': { before: 'working = true\n      let openingFailures', after: 'working = true\n      await prepareMobileApp()\n      let openingFailures', target: '^actual main starts its saved connection' },
  'update-before-module-ready': { before: 'const module = await handoff.prepared', after: 'const module = true', target: '^actual main waits for the real product module' },
  'metadata-cancel-does-not-abort': { before: '      metadata.abort()', after: '      void 0', target: '^actual main cancels only pending metadata and rereads its original pin while old success' },
  'late-metadata-clears-new-observation': { before: 'if (!controller.signal.aborted && cancelMetadata.current === cancelObservation)', after: 'if (true)', target: '^actual main cancels only pending metadata and rereads its original pin while old success' },
  'setup-retains-stale-metadata-pending': { before: '    setMetadataPending(false)\n    const controller', after: '    const controller', target: '^actual main clears an old update metadata observation' },
}
if (mutant && !variants[mutant]) throw Error('Unknown startup mutation: ' + mutant)
const mutation = mutant ? variants[mutant] : null
const targetFile = mutation?.file ?? connection
const owners = new Set(['apps/mobile/src/connection/module-download.ts', 'apps/mobile/src/conversation/OfflineConversation.tsx', 'apps/mobile/src/recovery/offline-reading.ts', 'apps/mobile/src/conversation/mobile-conversation-reader.tsx', 'apps/mobile/src/conversation/conversation-workspace.ts',
  'apps/mobile/src/conversation/conversation-content.tsx', 'apps/mobile/src/conversation/use-mobile-conversation-reading.tsx', connection, standalone, startup, 'apps/mobile/src/mobile-client.tsx', 'apps/mobile/src/connection/load-mobile-modules.ts',
  'apps/mobile/src/recovery/device-draft-index.ts', 'apps/mobile/src/recovery/device-draft-pages.ts',
  'apps/mobile/src/connection/load-mobile-editor.ts', 'apps/mobile/src/conversation/mobile-editor.tsx',
  'apps/mobile/src/conversation/mobile-composer-editor.ts', 'apps/mobile/src/conversation/mote-composer.tsx',
  'packages/client-ui/src/components/ComposerBinding.tsx', 'packages/client-ui/src/components/ComposerHost.tsx',
  'apps/mobile/src/connection/prepare-mobile-app.ts', 'apps/mobile/src/main.tsx', 'apps/mobile/src/MobileApp.tsx',
  'apps/mobile/src/navigation/defer-mobile-surface.tsx', 'apps/mobile/src/recovery/device-storage-lock.ts', 'apps/mobile/src/recovery/device-workface.ts', 'apps/mobile/src/recovery/workface.ts',
  'apps/mobile/test/mobile-startup.test.tsx', 'apps/mobile/test/mobile-update-workface.test.tsx', 'apps/mobile/test/mobile-update-connection.test.tsx', 'apps/mobile/test/short-connection-entry.test.tsx'])
export default { ...base, cacheDir: resolve(root, '.tmp/mobile-loading-review/vitest', mutant ?? 'normal'), plugins: [...base.plugins ?? [], {
  name: 'evaluated-mobile-startup', enforce: 'pre' as const, transform(original: string, id: string) {
    const file = relative(root, id.split('?')[0]!)
    if (!owners.has(file)) return
    let code = original
    if (mutation && file === targetFile) {
      if (code.split(mutation.before).length !== 2) throw Error('Startup mutation must change exactly one original anchor: ' + mutant)
      code = code.replace(mutation.before, mutation.after)
    }
    if (trace) {
      const sha = (value: string) => createHash('sha256').update(value).digest('hex'), row = { file, originalSHA256: sha(original), loadedSHA256: sha(code), mutation: mutation && file === targetFile ? mutant : null }
      appendFileSync(trace, JSON.stringify({ phase: 'transformed', ...row }) + '\n')
      code += `\nimport {appendFileSync as __startupEvaluated} from 'node:fs';__startupEvaluated(${JSON.stringify(trace)},${JSON.stringify(JSON.stringify({phase:'evaluated',...row})+'\n')});\n`
    }
    return code === original ? undefined : code
  }
}], test: { ...base.test, env: { MOBILE_TEST_BUILD_ID: 'short-page-build' },
  setupFiles: [...base.test.setupFiles, resolve(root, 'apps/mobile/test/mobile-build-identity-setup.ts')],
  include: process.env.MOBILE_STARTUP_RELATED ? ['test/mobile-update-workface.test.tsx', 'test/mobile-update-connection.test.tsx', 'test/short-connection-entry.test.tsx', 'test/connection-admission.test.tsx', 'test/mobile-recovery-connection.test.tsx'] : ['test/mobile-startup.test.tsx'],
  ...(mutation ? { testNamePattern: mutation.target } : {}), maxWorkers: 1, fileParallelism: false, passWithNoTests: false } }
