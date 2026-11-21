import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import base from './mote-discussion-threads.config.mts'

const mutation = process.env.AMUX_LINKED_MOTE_MUTATION
const linkedMotes = '../src/renderer/src/lib/linked-motes.ts'
const mutations = {
  'wrong-session': [linkedMotes, 'member.agentSessionId !== current.sessionId || ', ''],
  'offline-from-route-alias': [linkedMotes, ' && runtimeId === entry.reference.runtimeId', ''],
  'group-route-ignores-base': ['../../../packages/client-ui/src/components/MoteGroupInvitePicker.tsx',
    'discovery.byRuntime.get(candidate.reference.runtimeId) ?? []', '[...discovery.byRuntime.values()].flat()'],
  'group-thread-uses-local-reader': ['../src/renderer/src/components/MoteSessionConversation.tsx',
    'api.conversation.atSource({ hostId: sourceHost, expectedRuntimeId: runtimeId })', 'api.conversation'],
  'blocks-partial-refresh': ['../../../packages/client-ui/src/lib/use-conversation-view.ts',
    '&& wouldLoseReadRecords(prior, complete)', '']
} as const
if (mutation && !Object.hasOwn(mutations, mutation)) throw Error('Unknown linked Mote mutation')
export default defineConfig({
  ...base,
  plugins: [...base.plugins ?? [], { name: 'loaded-linked-mote-mutation', enforce: 'pre', transform(source, id) {
    if (!mutation) return
    const [file, before, after] = mutations[mutation as keyof typeof mutations]
    if (id.split('?')[0] !== resolve(import.meta.dirname, file)) return
    if (source.split(before).length !== 2) throw Error('The linked Mote mutation must load one original source anchor')
    const changed = source.replace(before, after), trace = process.env.AMUX_LINKED_MOTE_TRACE
    if (!trace) throw Error('A loaded-source trace is required')
    const digest = (value: string) => createHash('sha256').update(value).digest('hex')
    appendFileSync(trace, JSON.stringify({ mutation, before: digest(source), after: digest(changed) }) + '\n')
    return { code: changed, map: null }
  } }],
  test: { ...base.test, include: ['apps/desktop/test/mote-linked-origin.test.tsx', 'apps/desktop/test/runtime-host-transport.test.ts'], passWithNoTests: false }
})
