import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { AgentMuxControlServer } from '../../../../../packages/core/dist/public-rpc-server.js'
import { connectAgentMuxRpc } from '../../../../../packages/core/dist/public-rpc-client.js'
import { requestRelativeConversationView } from '../../../../../packages/core/dist/conversation.js'
import { settledConversationOpening } from '../../../../../packages/core/test/helpers/settled-conversation-opening.ts'

export async function historyFindSample({ root, directory, client, ref, source, opening, assemble }) {
  const socketPath = join(directory, 'control.sock')
  const server = new AgentMuxControlServer({ socketPath, coreClients: () => [{ hostId: ref.hostId, client }] })
  await server.start()
  try {
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
    const query = ' 构建失败 '
    let search, dense
    try {
      dense = await rpc.call('app.search', { hostId: ref.hostId, agentSessionId: ref.agentSessionId, mode: 'history', query: '保留', limit: 30, scanLimit: 1600 })
      search = await rpc.call('app.search', { hostId: ref.hostId, agentSessionId: ref.agentSessionId, mode: 'history', query, limit: 30, scanLimit: 1600 })
    } finally { rpc.dispose() }
    assert.equal(search.coverage.complete, true)
    const records = search.hits.flatMap(hit => hit.page.items.map(entry => entry.item.id))
    assert.deepEqual(records.toSorted(), ['earlier-1', 'earlier-2'])
    const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('AGENTMUX_') && !key.startsWith('CTXMUX_')))
    const { stdout } = await promisify(execFile)(process.execPath, [join(root, 'packages/core/bin/amux'), 'app', 'search', '--mode', 'history', '--host', ref.hostId,
      '--session', ref.agentSessionId, '--query', query], { env: { ...clean, AGENTMUX_RUNTIME_DIRECTORY: directory, AGENTMUX_STATE_DIRECTORY: join(directory, 'state'), AGENTMUX_AGENT_SESSION_STORE: join(directory, 'sessions.sqlite'), AGENTMUX_MESSAGE_QUEUE_PATH: join(directory, 'messages.sqlite') } })
    const originals = page => page.hits.map(hit => ({ reference: hit.reference, items: hit.page.items, nativeSource: hit.page.nativeSource }))
    const cli = JSON.parse(stdout).result
    assert.deepEqual(originals(cli), originals(search), JSON.stringify({ scope: cli.scope, coverage: cli.coverage, query: cli.query }))
    const targetFrames = {}, changesByView = {}, snapshots = [opening]
    for (const recordId of records) {
      const record = { hostId: ref.hostId, agentSessionId: ref.agentSessionId, source: { kind: 'native', ...source, recordId } }
      targetFrames[recordId] = await settledConversationOpening(input => client.readAgentConversation(input), { ...ref, record })
      snapshots.push((await assemble(targetFrames[recordId], undefined, { record })).snapshot)
    }
    for (const snapshot of snapshots) {
      const view = requestRelativeConversationView(snapshot.window.view)
      changesByView[view] = await client.readConversationChanges({ ...ref, checkpoint: snapshot.window.checkpoint, view })
    }
    return { search, dense, targetFrames, changesByView, changes: Object.values(changesByView)[0] }
  } finally { await server.stop() }
}
