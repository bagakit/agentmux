import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import { afterEach, expect, it } from 'vitest'
import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { consumeConversationWindowPage, projectConversationWindow } from '../src/conversation.js'
import { jsonl, nativeHistoryFixture } from './fixtures/native-history-session.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'

const closes: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close() })

const TARGET = { hostId: 'local', agentSessionId: 'private-agent' }
const TASK = { taskId: 'bo3fafai8', nativeToolCallId: 'toolu_bash', nativeTaskRunId: '0mwvzthvn-85ffca50' }
const otherTask = { taskId: 'bjr2tq1ow', nativeToolCallId: 'toolu_other', nativeTaskRunId: '0mwvzthyv-969d3053' }
const timestamp = new Date(fixtureEpoch(2, 3_723)).toISOString()
const row = (uuid: string, type: 'assistant' | 'user', content: unknown, extra: Record<string, unknown> = {}) => ({
  type, sessionId: 'native-main', uuid, timestamp, message: { role: type, content }, ...extra
})

function call(uuid: string, id: string, name: string, input: object) {
  return row(uuid, 'assistant', [{ type: 'tool_use', id, name, input }])
}
function result(uuid: string, parent: string, id: string, toolUseResult: object, isError?: boolean) {
  return row(uuid, 'user', [{ type: 'tool_result', tool_use_id: id, content: 'Original tool wire returned',
    ...(isError === undefined ? {} : { is_error: isError }) }], { parentUuid: parent, sourceToolAssistantUUID: parent, toolUseResult })
}
function launch(task = TASK, tool = 'Bash') {
  const parent = `call-${task.taskId}`
  return [call(parent, task.nativeToolCallId, tool, { command: 'original isolated background command', run_in_background: true }),
    result(`launch-${task.taskId}`, parent, task.nativeToolCallId, { backgroundTaskId: task.taskId, interrupted: false }, false)]
}
function notification(uuid: string, status: string, task = TASK, extra: Record<string, unknown> = {}) {
  return row(uuid, 'user', `<task-notification>\n<task-id>${task.taskId}</task-id>\n<tool-use-id>${task.nativeToolCallId}</tool-use-id>\n<output-file>/isolated/${task.taskId}.output</output-file>\n<status>${status}</status>\n<summary>Arbitrary summary wording</summary>\n</task-notification>`, {
    origin: { kind: 'task-notification', producer: 'session-task', runId: task.nativeTaskRunId }, promptSource: 'system', turnOrigin: 'task_notification', ...extra
  })
}
async function fixture(records: object[]) {
  const value = await nativeHistoryFixture('claude', jsonl(records))
  closes.push(value.close)
  return value
}

it('projects terminal results on appended native records after the foreground answer', async () => {
  const f = await fixture([...launch(), ...launch(otherTask), row('foreground-result', 'assistant', [{ type: 'text', text: 'Original foreground answer' }])])
  const input = { ...TARGET, maxBytes: 4 * 1024 * 1024 }
  const opened = consumeConversationWindowPage(await f.client.readAgentConversation(input))
  expect(opened.kind).toBe('complete')
  if (opened.kind !== 'complete') throw new Error('Expected one complete original view')
  expect(projectConversationWindow(opened.snapshot).historyPage?.items.every(item => !item.backgroundTask)).toBe(true)

  await appendFile(f.path, jsonl([notification('first-failed', 'failed'), notification('second-completed', 'completed', otherTask)]))
  const caughtUp = consumeConversationWindowPage(await f.client.readConversationChanges({ ...input,
    checkpoint: opened.snapshot.window.checkpoint, view: opened.snapshot.window.view! }))
  expect(caughtUp.kind).toBe('complete')
  if (caughtUp.kind !== 'complete') throw new Error('Expected one complete original changes view')
  const items = projectConversationWindow(caughtUp.snapshot).historyPage!.items
  expect(items.filter(item => item.backgroundTask).map(({ id, backgroundTask }) => ({ id, backgroundTask }))).toEqual([
    { id: 'first-failed', backgroundTask: { ...TASK, status: 'failed' } },
    { id: 'second-completed', backgroundTask: { ...otherTask, status: 'completed' } }
  ])
  expect(items.find(item => item.id === 'foreground-result')).not.toHaveProperty('turnOutcome')
  for (const control of f.controls) expect(control).not.toHaveBeenCalled()
})

it('keeps the first outcome of each exact task and rejects foreign or mutable evidence without losing records', async () => {
  const f = await fixture([
    notification('early', 'failed'), ...launch(), ...launch(otherTask),
    notification('human', 'failed', TASK, { origin: { kind: 'human' }, promptSource: 'typed' }),
    notification('wrong-call', 'completed', { ...TASK, nativeToolCallId: otherTask.nativeToolCallId }),
    notification('rewritten', 'failed', TASK, { promptRewritten: true }),
    notification('different-producer', 'failed', TASK, { origin: { kind: 'task-notification', runId: TASK.nativeTaskRunId } }),
    notification('real-failure', 'failed'), notification('duplicate', 'failed'), notification('late', 'completed'),
    notification('late-progress', 'running'), notification('unstarted', 'failed', { ...TASK, taskId: 'bunknown' }),
    notification('sidechain', 'failed', otherTask, { isSidechain: true })
  ])
  const page = await f.client.sessionHistoryPage(TARGET.agentSessionId)
  expect(page.items.flatMap(item => item.backgroundTask ? [item.id] : [])).toEqual(['real-failure'])
  expect(page.items.find(item => item.id === 'human')?.kind).toBe('user-message')
  expect(page.items.find(item => item.id === 'duplicate')).toBeDefined()
  expect(page.items.some(item => item.id === 'sidechain')).toBe(false)
  expect(await f.bytes()).toEqual(f.before)
})

it('confirms an original TaskStop on its known Bash task and preserves original RPC and CLI reads', async () => {
  const f = await fixture([
    ...launch(),
    call('wrong-interruption', 'toolu_wrong_stop', 'TaskStop', { task_id: otherTask.taskId }),
    result('wrong-stop-result', 'wrong-interruption', 'toolu_wrong_stop', { task_id: TASK.taskId, task_type: 'local_bash' }),
    call('real-interruption', 'toolu_stop', 'TaskStop', { task_id: TASK.taskId }),
    result('rejected-original', 'real-interruption', 'toolu_stop', { task_id: TASK.taskId, task_type: 'local_bash' }, true),
    result('original-stop', 'real-interruption', 'toolu_stop', { task_id: TASK.taskId, task_type: 'local_bash' }),
    notification('late-completed', 'completed')
  ])
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: () => [{ hostId: 'local', client: f.client }] })
  await server.start(); closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); closes.push(() => rpc.dispose())
  const input = { ...TARGET, source: 'native' as const }
  const page = await rpc.call('agent.history', input)
  const stopped = { taskId: TASK.taskId, nativeToolCallId: TASK.nativeToolCallId, status: 'stopped' }
  const milestones = (entries: typeof page.items) => entries.flatMap(entry => entry.kind === 'item' && 'backgroundTask' in entry.item
    ? [{ id: entry.item.id, task: entry.item.backgroundTask }] : [])
  expect(milestones(page.items)).toEqual([{ id: 'original-stop', task: stopped }])
  const resultCli = await runCompiledObjectCli(['agent', 'history', '--host', 'local', '--session', TARGET.agentSessionId, '--source', 'native'], objectCliEnvironment(f.root))
  expect(resultCli.code, resultCli.stderr).toBe(0)
  expect(milestones(JSON.parse(resultCli.stdout).result.items)).toEqual([{ id: 'original-stop', task: stopped }])
  expect(await f.bytes()).toEqual(f.before)
})

it('does not borrow the same task ID and native Session ID from another bound profile', async () => {
  const original = await fixture([...launch(), notification('original-profile-outcome', 'completed')])
  const different = await fixture([...launch(TASK, 'CustomTool'), notification('different-profile-outcome', 'failed')])
  const read = (f: typeof original) => f.client.sessionHistoryPage(TARGET.agentSessionId, { limit: 1 })
  expect((await read(original)).items).toMatchObject([{ id: 'original-profile-outcome', backgroundTask: { ...TASK, status: 'completed' } }])
  expect((await read(different)).items[0]).not.toHaveProperty('backgroundTask')
})
