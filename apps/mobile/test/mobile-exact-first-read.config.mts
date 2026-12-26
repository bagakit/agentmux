import { resolve, relative } from 'node:path'
import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import react from '@vitejs/plugin-react'
import base from '../../../packages/core/test/mobile-terminal-coalescing.config.mts'
import { workspaceSourceExport } from '../../../packages/core/test/helpers/workspace-source-export.mjs'
import owning from '../../desktop/scripts/fixtures/mote-navigation-footer/vitest.owning.config.mts'

const root = resolve(import.meta.dirname, '../../..'), trace = process.env.MOBILE_EXACT_LOADED
const graph = process.env.MOBILE_EXACT_GRAPH
const mutant = process.env.MOBILE_EXACT_MUTANT
const variants: Record<string, { file: string; before: string; after: string; test: string }> = {
  'skip-recovered-address': { file: 'packages/core/src/relay-hosted-routes.ts',
    before: 'if (!address) {\n            // The original address', after: 'if (address === null) {\n            // The original address',
    test: '^the paired mobile retries a half-open reader' },
  'stop-after-inconclusive-reader': { file: 'apps/mobile/src/connection/MobileConnectionRoot.tsx',
    before: 'timer = setTimeout(() => recheckBoundReader?.(),', after: 'timer = setTimeout(() => {},',
    test: '^the paired mobile retries a half-open reader' },
  'lose-invalidated-status': { file: 'apps/mobile/src/conversation/use-hosted-conversation.ts',
    before: 'if (sameRun && readingActivity) dirty = true', after: '',
    test: '^a paired phone spends.*held status reply' },
  'discard-startup-activity-reply': { file: 'apps/mobile/src/conversation/use-hosted-conversation.ts',
    before: "if (result.metadata.state === 'unconfirmed') { patch({ activity: null }); return }",
    after: "if (result.metadata.state === 'unconfirmed') { clearActivity(); return }",
    test: '^a paired phone spends.*same-Run refresh' },
  'drop-startup-activity': { file: 'apps/mobile/src/conversation/use-hosted-conversation.ts',
    before: 'clearActivity(sameRun); void sessionMetadata()', after: 'clearActivity(); void sessionMetadata()',
    test: '^a paired phone spends.*same-Run refresh' },
  'release-before-device-binding': { file: 'apps/mobile/src/MobileApp.tsx',
    before: 'if (released === client || client && !connected) return', after: 'if (released === client) return; if (client && !connected) { setReleased(client); return }',
    test: '^a paired phone spends' },
  'metadata-before-first-page': { file: 'apps/mobile/src/conversation/use-hosted-conversation.ts',
    before: 'if (!preferFirstPage || view.snapshot || view.error) void sessionMetadata()', after: 'if (true) void sessionMetadata()',
    test: '^a paired phone spends' },
  'wait-whole-directory': { file: 'apps/mobile/src/connection/MobileConnectionRoot.tsx', before: 'waitForReady: false', after: 'waitForReady: true', test: '^actual main reads' },
  'ignore-saved-mobile-standby': { file: 'apps/mobile/src/connection/MobileConnectionRoot.tsx',
    before: 'if (reopenSavedWorkface) {',
    after: 'if (false) {', test: '^a paired mobile cold open' },
  'ignore-mobile-active-reader': { file: 'apps/mobile/src/connection/MobileConnectionRoot.tsx', before: 'const result = await value.recheckRelayReader?.()', after: 'const result = undefined', test: '^the paired mobile foreground.*immediate' },
  'stop-at-first-mobile-standby': { file: 'packages/core/src/relay-hosted-routes.ts',
    before: 'firstAvailableRead(eligible, concurrent, lifetime', after: 'firstAvailableRead(concurrent === 1 ? eligible.slice(0, 1) : eligible, concurrent, lifetime',
    test: '^the paired mobile foreground.*immediate' },
  'drop-delayed-mobile-output': { file: 'packages/core/src/hosted-client.ts',
    before: 'const relayReadings = relayReadingsAwaitingEvents', after: 'const relayReadings = undefined',
    test: '^the paired mobile foreground.*delayed' },
  'tie-output-to-directory': { file: 'packages/core/src/hosted-client.ts',
    before: 'renewRelayAttachments(relayReadings, () => !disposed && admittedControlEpoch === controlEpoch)',
    after: 'renewRelayAttachments(relayReadings, () => !disposed && !ended && epoch === eventEpoch && admittedControlEpoch === controlEpoch)',
    test: '^the paired mobile renews active output readers.*keep first reader' },
  'defer-renewal-registration': { file: 'packages/core/src/hosted-client.ts',
    before: "if (mode !== 'relay-renewal') await connectControl()", after: 'await connectControl()',
    test: '^the paired mobile renews active output readers.*release first reader' },
  'keep-mobile-standby-after-proof': { file: 'packages/core/src/relay-hosted-routes.ts',
    before: "owner.availability === 'connected' && ownsReader()) active.abort()", after: "owner.availability === 'connected' && ownsReader()) void active",
    test: '^the paired mobile healthy original reader' },
  'stale-mobile-connection': { file: 'apps/mobile/src/connection/MobileConnectionRoot.tsx',
    before: "noteUpdates(event.observation.state === 'unavailable')", after: 'noteUpdates(false)', test: '^marks interrupted updates' },
  'directory-closes-conversation': { file: 'apps/mobile/src/connection/MobileConnectionRoot.tsx', before: '        release = value.onEvent(event => {',
    after: "        release = value.onEvent(event => {\n          if (event.type === 'session-observation-state' && event.observation.state === 'unavailable') { observation = { state: 'disconnected', message: 'Directory failed' }; publish(); return }", test: '^actual main reads' },
  'focus-misses-empty-ready': { file: 'apps/mobile/src/navigation/MobileSpatialNavigation.tsx', before: "if (event.type === 'session-observation-state') {", after: "if (event.type === 'session-observation-state') return\n      if (false) {", test: '^the original Focus' },
  'references-miss-empty-ready': { file: 'apps/mobile/src/conversation/use-mobile-agent-references.ts', before: "event.type === 'session-observation-state' || event.type === 'connection-state'", after: "event.type === 'connection-state'", test: '^the original Focus' },
}
if (mutant && !variants[mutant]) throw Error('Unknown Mobile exact-first-read mutation')
if (mutant && !trace) throw Error('A mutation requires an evaluated-source trace')
const variant = mutant ? variants[mutant] : undefined
const { buildSync } = createRequire(resolve(root, 'packages/core/package.json'))('esbuild')
const listener = resolve(root, '.tmp/mobile-exact-first-read/listener.mjs')
buildSync({ entryPoints: [resolve(root, 'packages/core/src/control-endpoint-listener-worker.ts')], outfile: listener,
  bundle: true, platform: 'node', format: 'esm', packages: 'external', logLevel: 'silent' })
process.env.HOST_LIFECYCLE_LISTENER_ENTRY = listener
process.env.NODE_OPTIONS = [process.env.NODE_OPTIONS, '--import', JSON.stringify(resolve(root, 'apps/host/test/host-lifecycle-recovery-node-loader.mjs'))].filter(Boolean).join(' ')
const aliases = (owning.resolve!.alias as Array<{ find: RegExp; replacement: string }>).filter(item =>
  !item.find.test('@agentmux/identity/runtime-source'))
const owners = new Set(['apps/mobile/src/main.tsx', 'apps/mobile/src/connection/MobileConnectionRoot.tsx', 'apps/mobile/src/MobileApp.tsx',
  'apps/mobile/src/conversation/use-hosted-conversation.ts', 'apps/mobile/src/conversation/MobileConversationSurface.tsx',
  'apps/mobile/src/navigation/MobileSpatialNavigation.tsx', 'apps/mobile/src/conversation/use-mobile-agent-references.ts',
  'packages/core/src/hosted-client.ts', 'packages/core/src/relay-hosted.ts', 'packages/core/src/relay-hosted-routes.ts', 'apps/mobile/test/mobile-exact-first-read.test.tsx'])
const headless = '@agentmux/terminal-semantics/headless'
export default { ...base, root: resolve(root, 'apps/mobile'), resolve: { ...base.resolve, alias: [
  { find: headless, replacement: workspaceSourceExport(root, headless) }, ...aliases,
  ...base.resolve!.alias as Array<{ find: RegExp; replacement: string }>],
  conditions: ['browser', 'module', 'import'], dedupe: ['react', 'react-dom'] },
  cacheDir: resolve(root, '.tmp/mobile-exact-first-read/cache'),
  plugins: [react(), ...base.plugins ?? [], { name: 'evaluated-mobile-exact-first-read', enforce: 'pre' as const, transform(code: string, id: string) {
    const file = relative(root, id.split('?')[0]!)
    if (graph && /^(?:apps\/(?:mobile|host)|packages\/[^/]+)\/.+\.[cm]?[jt]sx?$/u.test(file) && !file.includes('/node_modules/')) {
      appendFileSync(graph, JSON.stringify({ file, sha256: createHash('sha256').update(code).digest('hex') }) + '\n')
    }
    if (!trace || !owners.has(file)) return
    let loaded = code
    if (variant?.file === file) {
      if (code.split(variant.before).length !== 2) throw Error('Mutation must change one original anchor: ' + mutant)
      loaded = code.replace(variant.before, variant.after)
    }
    const hash = (value: string) => createHash('sha256').update(value).digest('hex')
    const row = { file, originalSHA256: hash(code), loadedSHA256: hash(loaded), mutation: variant?.file === file ? mutant : null }
    appendFileSync(trace, JSON.stringify({ phase: 'transformed', ...row }) + '\n')
    return loaded + `\nimport {appendFileSync as __mobileExactEvaluated} from 'node:fs';__mobileExactEvaluated(${JSON.stringify(trace)},${JSON.stringify(JSON.stringify({phase:'evaluated',...row})+'\n')});\n`
  } }], test: { ...base.test, include: ['test/mobile-exact-first-read.test.tsx'], environment: 'node', environmentMatchGlobs: [],
    setupFiles: [resolve(root, 'apps/mobile/test/device-locks.ts')], ...(variant ? { testNamePattern: variant.test } : {}),
    maxWorkers: 1, fileParallelism: false, passWithNoTests: false, testTimeout: 30000, hookTimeout: 20000 } }
