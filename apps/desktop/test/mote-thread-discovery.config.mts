import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import base from './mote-discussion-threads.config.mts'
const root = resolve(import.meta.dirname, '../../..')
const variants: Record<string, [string, string, string]> = {
  'search-disconnected': ['packages/client-ui/src/components/MoteConversationThreads.tsx', '(!search || summary.search.includes(search))', 'true'],
  'report-filter-disconnected': ['packages/client-ui/src/components/MoteConversationThreads.tsx', "value === 'question' ? summary.question : value === 'reported' ? summary.reported : !summary.read", 'true'],
  'inline-wrong-host': ['packages/client-ui/src/components/MoteConversationThreads.tsx', 'event.sources.some(source => sameActor(source.main, actor))', 'event.sources.some(source => source.main.agentSessionId === actor.agentSessionId)'],
  'inline-disconnected': ['packages/client-ui/src/components/MoteConversationThreads.tsx', 'current && page && work && actor ? <InlineWorkThreads', 'false ? <InlineWorkThreads'],
  'dispatch-count-is-worker-count': ['packages/client-ui/src/components/MoteConversationThreads.tsx', 'const workerCount = new Set(event.sources.map(source => JSON.stringify([source.origin.hostId, source.origin.recipientSessionId]))).size', 'const workerCount = event.sources.length'],
  'search-ignores-foreground': ['packages/client-ui/src/components/MoteConversationThreads.tsx', 'discovering={discovering && viewport.visible}', 'discovering={discovering}'],
  'hidden-work-reading': ['packages/client-ui/src/components/MoteConversationThreads.tsx', "visible={visible && view === 'work'}", 'visible={visible}'],
  'handson-wrong-agent': ['apps/desktop/src/renderer/src/components/MoteHandsonThreads.tsx', 'agentSessionId={agent.agentSessionId} identity={handsonEvent', 'agentSessionId="unrelated-agent" identity={handsonEvent'],
  'handson-wrong-zone': ['apps/desktop/src/renderer/src/lib/mote-handson.ts', ' || location.zoneId !== project.zoneId', ''],
  'handson-keep-unsent-frozen': ['apps/desktop/src/renderer/src/components/MoteHandsonCreation.tsx', 'if (!frozen) useLauncherState.getState().setMoteHandsonDraft(draftKey, editable, retained)', 'if (false) useLauncherState.getState().setMoteHandsonDraft(draftKey, editable, retained)'],
  'handson-keep-rejected-frozen': ['apps/desktop/src/renderer/src/components/MoteHandsonCreation.tsx', "if (thread.state === 'rejected')", 'if (false)'],
  'handson-link-to-work': ['apps/desktop/src/renderer/src/components/MoteSpaceFrame.tsx', "handsonOperation(explicitEntry.eventId) === undefined ? 'work' : 'handson'", "'work' as const"]
}
const mutation = process.env.AGENTMUX_THREAD_DISCOVERY_MUTATION
if (mutation && !variants[mutation]) throw Error('Unknown thread discovery mutation')
export default defineConfig({ ...base,
  // The joined public Host/Core fixture exercises Capsule imports through Core's original index.
  resolve: { ...base.resolve, alias: [...base.resolve!.alias as [],
    ...['node', 'runtime'].map(entry => ({ find: '@agentmux/capsule/' + entry, replacement: resolve(root, 'packages/capsule/src/' + entry + '.ts') })),
    { find: '@agentmux/capsule', replacement: resolve(root, 'packages/capsule/src/index.ts') }] },
  plugins: [...base.plugins ?? [], { name: 'loaded-thread-discovery-counterexample', enforce: 'pre', transform(original, id) {
    if (!mutation) return
    const [file, before, after] = variants[mutation]!
    if (relative(root, id.split('?')[0]!) !== file) return
    if (original.split(before).length !== 2) throw Error('Expected one exact source anchor: ' + mutation)
    const changed = original.replace(before, after), trace = process.env.AGENTMUX_THREAD_DISCOVERY_TRACE
    if (!trace) throw Error('Mutation trace required')
    const hash = (value: string) => createHash('sha256').update(value).digest('hex')
    appendFileSync(trace, JSON.stringify({ mutation, file, original: hash(original), changed: hash(changed) }) + '\n')
    return { code: changed, map: null }
  } }],
  test: { ...base.test, include: ['apps/desktop/test/mote-thread-discovery.test.tsx', 'apps/desktop/test/mote-handson-desktop.test.tsx'], passWithNoTests: false, testTimeout: 15000 }
})
