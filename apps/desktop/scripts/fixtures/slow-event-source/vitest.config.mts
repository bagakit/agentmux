import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'
import base from '../terminal-restart-memory/vitest.config.mts'
import source from '../../../test/vitest.mote-context.config.mts'
const store = 'apps/desktop/src/renderer/src/store.ts'
const interaction = 'apps/desktop/src/renderer/src/lib/terminal-interaction-observation.ts'
const performance = 'apps/desktop/src/renderer/src/lib/renderer-performance.ts'
const terminalView = 'apps/desktop/src/renderer/src/components/TerminalView.tsx'
const xterm = process.env.AGENTMUX_TEST_XTERM_ROOT
const mutations = {
  event: [store, 'rendererPerformance.sessionEvent(event.event.type, observationStarted, observationSource)',
    'rendererPerformance.sessionEvent(event.event.type, observationStarted, null)'],
  request: [interaction, "current.slow('write-request', elapsed, startedAt, source)",
    "current.slow('write-request', elapsed, startedAt, { ...current.readSource() })"],
  'eager-write-details': [performance, 'elapsed < SLOW_EVENT_MIN_MS ? null : { ...owner, regionId, cause,', 'false ? null : { ...owner, regionId, cause,'],
  'eager-write-owner': [terminalView, 'observationStarted, performanceOwner, observationRegion, cause)',
    'observationStarted, { ...performanceOwner }, observationRegion, cause)'],
  'retain-retired-attachment': [terminalView, 'observationLifetime.signal, attachmentId, sessions.detach.bind(sessions))',
    'observationLifetime.signal, attachmentId, id => sessions.detach(id))']
} as const
export default { ...base, resolve: { ...source.resolve,
  alias: [...(xterm ? [{ find: /^@xterm\/xterm$/u, replacement: resolve(xterm, 'lib/xterm.mjs') }] : []),
    ...(Array.isArray(source.resolve?.alias) ? source.resolve.alias : [])] }, plugins: [...(base.plugins ?? []), {
  name: 'slow-event-source', enforce: 'pre' as const,
  transform(source: string, id: string) {
    const path = relative(base.root!, id.split('?')[0]!)
    if (![store, interaction, terminalView, performance].includes(path)) return
    let code = source, applied: string | null = null
    const mutation = process.env.AGENTMUX_SLOW_SOURCE_MUTATION
    if (mutation) {
      assert.ok(Object.hasOwn(mutations, mutation))
      const [target, from, to] = mutations[mutation as keyof typeof mutations]
      if (path === target) { assert.equal(code.split(from).length - 1, 1); code = code.replace(from, to); applied = mutation }
    }
    if (process.env.AGENTMUX_SLOW_SOURCE_LOADED) appendFileSync(process.env.AGENTMUX_SLOW_SOURCE_LOADED,
      JSON.stringify({ path, mutation: applied, sourceSHA256: createHash('sha256').update(source).digest('hex'),
        effectiveSHA256: createHash('sha256').update(code).digest('hex') }) + '\n')
    return code === source ? undefined : { code, map: null }
  }
}], test: { ...base.test, include: ['apps/desktop/test/session-event-cost.test.ts', 'apps/desktop/test/session-event-store.test.tsx',
  'apps/desktop/test/terminal-incident-product.test.tsx', 'apps/desktop/test/renderer-performance-event-coverage.test.tsx',
  'apps/desktop/test/xterm-local-link-gesture.test.ts'],
  globalSetup: source.test?.globalSetup, passWithNoTests: false, maxWorkers: 1, fileParallelism: false } }
