import { access, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { startAgentMuxHost } from '../../../../apps/host/src/host.ts'
import { AgentMuxFileAgentSessionStore, AgentMuxSpatialStateStore, defaultAgentMuxControlSocketPath } from '../../dist/index.js'

// Host code is loaded from source by the original Host fixture loader. Core and
// the private ACP actor must come from the candidate's actual package output.
const storePath = process.env.AGENTMUX_AGENT_SESSION_STORE
const state = process.env.AGENTMUX_STATE_DIRECTORY
const socketPath = defaultAgentMuxControlSocketPath()
const workspace = { id: 'acp-fixture-workspace', hostId: 'local', name: 'Private ACP Workspace', path: dirname(state), kind: 'folder' }
const configurationPath = join(state, 'acp-original-configuration.json')
try { await access(configurationPath) }
catch (error) {
  if (error.code !== 'ENOENT') throw error
  await writeFile(configurationPath, JSON.stringify({ workspaces: [workspace], executors: {}, appearance: {} }), { mode: 0o600 })
}
const spatial = new AgentMuxSpatialStateStore(join(state, 'spatial-state.json'))
await spatial.registerFolder(workspace)
const store = new AgentMuxFileAgentSessionStore(storePath)
const settle = store.settlePromptAdmission.bind(store)
const forceEarlyReply = join(state, 'force-acp-reply-before-ack'), replySaved = join(state, 'acp-reply-before-ack')
const activityReady = join(state, 'acp-failed-activity-ready'), ackSaved = join(state, 'acp-ack-during-activity')
const exists = path => access(path).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error })
async function waitForReceipt(path) {
  for (let attempt = 0; !await exists(path); attempt++) {
    if (attempt === 150) throw new Error(`The fixture did not observe ${path}.`)
    await delay(20)
  }
}
async function acknowledgeWhileActivityCommits(mutation) {
  if (mutation.type !== 'upsert' || mutation.item.status !== 'failed' || mutation.item.content !== 'Prompt reply'
      || !await exists(forceEarlyReply)) return
  await writeFile(activityReady, '')
  await waitForReceipt(ackSaved)
}
const compareWithTimeline = store.compareAndSwapMetadataWithTimeline.bind(store)
store.compareAndSwapMetadataWithTimeline = async (expected, next, mutation, signal, scope) => {
  await acknowledgeWhileActivityCommits(mutation)
  return await compareWithTimeline(expected, next, mutation, signal, scope)
}
let busyOnce = true
store.settlePromptAdmission = async (expected, next, signal) => {
  if (expected.admission?.submissionId !== 'original-prompt' || !await exists(forceEarlyReply)) return await settle(expected, next, signal)
  if (next.nativeResult?.correlation?.kind === 'native-request-end') {
    if (busyOnce) {
      busyOnce = false
      throw Object.assign(new Error('Injected temporary ACP receipt write failure'), { code: 'AGENT_SESSION_STORE_BUSY' })
    }
    await settle(expected, next, signal)
    await writeFile(replySaved, expected.admission.native.outcome)
    return
  }
  if (next.admission?.native?.outcome === 'admitted') {
    await waitForReceipt(replySaved)
    await waitForReceipt(activityReady)
    await settle(expected, next, signal)
    await writeFile(ackSaved, '')
    return
  }
  await settle(expected, next, signal)
}
const host = await startAgentMuxHost({ store, configurationPath,
  socketPath, desktopSocketPath: socketPath + '.desktop' })
const { owner } = await host.hosted.call('runtime.owner.identity', {})
process.stdout.write(JSON.stringify({ owner, socketPath }) + '\n')
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
  void host.dispose().then(() => process.exit(0), error => { console.error(error); process.exit(1) })
})
