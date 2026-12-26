import { appendFile, mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentProviderRegistry } from '../../src/agent-provider.js'
import { AgentMuxClient } from '../../src/client.js'
import { AgentMuxFileAgentSessionStore } from '../../src/agent-session-store.js'
import { encodeCwdDirname } from '../../../providers/src/grok/native-history.js'
import { grokChunk, grokDone, grokUser } from '../fixtures/grok-updates.js'
import { projectSessionUserMessages } from '../../src/session-user-messages.js'
import type { AgentMuxStoredAgentSession, AgentSessionHistoryObservation } from '../../src/types.js'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); vi.restoreAllMocks() })
const jsonl = (rows: unknown[]) => rows.map(row => JSON.stringify(row)).join('\n') + '\n'
const user = (text = 'Equal native input.') => grokUser('native-grok', text)
const assistant = (text = 'Native answer.') => [grokChunk('native-grok', text), grokDone('native-grok')]

async function fixture(locator: 'id' | 'updates' = 'id', persisted = true) {
  const root = await mkdtemp(join(tmpdir(), 'grok-native-observe-'))
  const workspace = join(root, 'workspace')
  const directory = join(root, 'sessions', encodeCwdDirname(workspace), 'native-grok')
  await mkdir(directory, { recursive: true })
  const path = join(directory, 'updates.jsonl'), updates = join(directory, 'chat_history.jsonl')
  const summary = join(directory, 'summary.json'), storePath = join(root, 'store.json')
  if (persisted) await writeFile(path, jsonl([user(), ...assistant()]))
  await writeFile(updates, '')
  await writeFile(summary, JSON.stringify({ info: { id: 'native-grok', cwd: workspace } }))
  const store = new AgentMuxFileAgentSessionStore(storePath)
  const session: AgentMuxStoredAgentSession = { kind: 'agent', providerId: 'grok', executorId: 'grok',
    agentSessionId: 'grok-original', hostId: 'local', workspacePath: workspace, run: { runId: 'grok-healthy' },
    retiredRuns: [], createdAt: 1, updatedAt: 1, hookBindingId: 'private-binding', hookToken: 'private-token',
    nativeHandle: { kind: 'provider', providerId: 'grok', sessionId: 'native-grok',
      ...(locator === 'updates' ? { transcriptPath: path } : {}) } }
  await store.compareAndSwap(null, session)
  const durable = await readFile(storePath)
  const physical: Promise<unknown>[] = [], load = store.load.bind(store)
  vi.spyOn(store, 'load').mockImplementation(() => { const p = load(); physical.push(p); return p })
  const clients: AgentMuxClient[] = []
  const newClient = () => {
    const client = new AgentMuxClient({ store }); clients.push(client)
    const kernel = Reflect.get(client, 'kernel')
    const controls = ['connect', 'start', 'input', 'resize', 'stop', 'attach', 'status'].map(name =>
      vi.spyOn(kernel, name).mockImplementation(() => { throw new Error('Read must not control a Run: ' + name) }))
    return { client, controls }
  }
  const first = newClient()
  cleanups.push(async () => {
    await Promise.all(clients.map(client => client.dispose()))
    await Promise.allSettled(physical)
    expect(await readFile(storePath)).toEqual(durable)
    await rm(root, { recursive: true, force: true })
  })
  return { ...first, root, path, updates, summary, session, newClient, options: { env: { GROK_HOME: root } } }
}

it.each(['id', 'updates'] as const)('Grok %s locator observes durable native user/assistant append through public Client and native input projection', async locator => {
  const f = await fixture(locator)
  const before = await f.client.sessionHistoryPage('grok-original', { ...f.options, limit: 1 })
  expect(before.items.map(item => item.kind)).toEqual(['assistant-message'])
  const events: AgentSessionHistoryObservation[] = []
  const handle = await f.client.observeSessionHistory('grok-original', event => events.push(event), f.options)
  await appendFile(f.updates, jsonl([{ timestamp: 1, method: 'session/update', params: { sessionId: 'native-grok' } }]))
  await new Promise(resolve => setTimeout(resolve, 30))
  expect(events).toEqual([])
  // The native writer can retain its descriptor; observe the file rather than only its parent.
  const writer = await open(f.path, 'a')
  try { await writer.write(jsonl([user(), ...assistant('Second answer.')])) } finally { await writer.close() }
  await vi.waitFor(() => expect(events.some(event => event.kind === 'invalidated')).toBe(true))
  const fresh = await f.client.sessionHistoryPage('grok-original', f.options)
  const inputs = projectSessionUserMessages({ agentSessionId: 'grok-original', historyPage: fresh })
  expect(fresh.items.filter(item => item.kind !== 'activity').map(item => [item.kind, item.contentParts.filter(part => part.kind === 'text').map(part => part.text).join('')])).toEqual([
    ['user-message', 'Equal native input.'], ['assistant-message', 'Native answer.'],
    ['user-message', 'Equal native input.'], ['assistant-message', 'Second answer.']
  ])
  expect(new Set(fresh.items.map(item => item.id)).size).toBe(4)
  expect(inputs.map(input => input.content)).toEqual(['Equal native input.', 'Equal native input.'])
  expect(inputs[0]!.author).toEqual({ kind: 'unknown' })
  expect(fresh.items.at(-1)!.messagePhase).toBe('final')
  const older = await f.client.sessionHistoryPage('grok-original', { ...f.options, cursor: before.nextCursor!, limit: 1 })
  expect(older.items.map(item => item.kind)).toEqual(['user-message'])
  handle.dispose()
  const received = events.length
  await appendFile(f.path, jsonl([user('Hidden late change.')]))
  await new Promise(resolve => setTimeout(resolve, 30))
  expect(events).toHaveLength(received)
  await f.client.dispose()
  const restored = f.newClient()
  const restoredPage = await restored.client.sessionHistoryPage('grok-original', f.options)
  expect(restoredPage.source).toEqual({ providerId: 'grok', nativeSessionId: 'native-grok' })
  expect(restoredPage.items).toHaveLength(5)
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0, 0])
  expect(restored.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0, 0])
})

it('Grok refuses a foreign summary for observation while retaining read-only Run capability', async () => {
  const f = await fixture('updates')
  await writeFile(f.summary, JSON.stringify({ info: { id: 'foreign', cwd: f.session.workspacePath } }))
  await expect(f.client.observeSessionHistory('grok-original', () => {}, f.options)).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0, 0])
})

it('Grok id-only source watches the exact file before its first durable conversation arrives', async () => {
  const f = await fixture('id', false)
  const events: AgentSessionHistoryObservation[] = []
  const handle = await f.client.observeSessionHistory('grok-original', event => events.push(event), f.options)
  await writeFile(f.path, jsonl([user(), ...assistant()]))
  await vi.waitFor(() => expect(events.some(event => event.kind === 'invalidated')).toBe(true))
  expect((await f.client.sessionHistoryPage('grok-original', f.options)).items.map(item => item.kind)).toEqual(['user-message', 'assistant-message'])
  handle.dispose()
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0, 0])
})

it('Grok source replacement reports unavailable, preserves the old cut and releases cancellation', async () => {
  const f = await fixture()
  const page = await f.client.sessionHistoryPage('grok-original', { ...f.options, limit: 1 })
  const events: AgentSessionHistoryObservation[] = []
  const controller = new AbortController()
  const handle = await f.client.observeSessionHistory('grok-original', event => events.push(event), { ...f.options, signal: controller.signal })
  const replacement = join(f.root, 'replacement.jsonl')
  await writeFile(replacement, jsonl([user('replacement')]))
  await rename(replacement, f.path)
  await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ kind: 'unavailable', code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })))
  await expect(f.client.sessionHistoryPage('grok-original', { ...f.options, cursor: page.nextCursor! })).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
  controller.abort(); handle.dispose()
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0, 0])
})

async function agentHostFixture() {
  const f = await fixture('id', false)
  const host = join(f.root, 'agent-host'), id = 'native-grok'
  const project = f.session.workspacePath.split(/[^a-zA-Z0-9]+/u).filter(Boolean).join('-')
  const transcript = join(host, 'projects', project, 'agent-transcripts', id)
  const session = join(host, 'sessions', id)
  await mkdir(transcript, { recursive: true })
  await mkdir(session, { recursive: true })
  const path = join(transcript, id + '.jsonl'), metadata = join(session, 'meta.json')
  const identity = { sessionId: id, workspacePaths: [f.session.workspacePath] }
  const message = (role: string, text: string) => ({ role, message: { content: [{ type: 'text', text }] } })
  await writeFile(metadata, JSON.stringify(identity))
  await writeFile(path, jsonl([message('user', 'Inspect the report'),
    { role: 'assistant', message: { content: [{ type: 'tool_use', id: 'call', name: 'read', input: { file: 'report' } }] } },
    message('assistant', 'Reading the report')]))
  return { ...f, path, identity, metadata, message }
}

it('reads an Agent Host transcript by original identity, pages through tools and observes the same file', async () => {
  const f = await agentHostFixture()
  const provider = new AgentProviderRegistry().get('grok')
  const context = { agentSessionId: f.session.agentSessionId, source: { providerId: 'grok', nativeSessionId: f.identity.sessionId },
    command: 'grok', args: [], ...f.options, workspacePath: f.session.workspacePath, limit: 100, signal: new AbortController().signal }
  const checkpoint = await provider.readConversationChanges!({ ...context, tail: true })
  const page = await f.client.sessionHistoryPage(f.session.agentSessionId, { ...f.options, limit: 1 })
  expect(page.items).toMatchObject([{ kind: 'assistant-message', contentParts: [{ text: 'Reading the report' }] }])
  expect(page.items[0]?.messagePhase).toBeUndefined()
  const older = await f.client.sessionHistoryPage(f.session.agentSessionId, { ...f.options, cursor: page.nextCursor! })
  expect(older.items).toMatchObject([{ kind: 'user-message', contentParts: [{ text: 'Inspect the report' }] },
    { kind: 'activity', contentParts: [{ kind: 'tool-call', name: 'read', callId: 'call' }] }])
  const events: AgentSessionHistoryObservation[] = []
  const handle = await f.client.observeSessionHistory(f.session.agentSessionId, event => events.push(event), f.options)
  try {
    await appendFile(f.path, jsonl([f.message('assistant', 'Read the report')]))
    await vi.waitFor(() => expect(events.some(event => event.kind === 'invalidated')).toBe(true))
    const fresh = await f.newClient().client.sessionHistoryPage(f.session.agentSessionId, f.options)
    expect(fresh.items.slice(0, 3)).toEqual([...older.items, ...page.items])
    expect(fresh.items.at(-1)?.contentParts).toMatchObject([{ text: 'Read the report' }])
    const changes = await provider.readConversationChanges!({ ...context, after: checkpoint.cursor })
    expect(changes.items).toEqual(fresh.items.slice(3))
    const recordId = changes.items[0]!.id
    expect(await provider.readSessionHistoryRecord!({ ...context, recordId })).toEqual(changes.items[0])
    await expect(provider.readSessionHistoryRecord!({ ...context, recordId: 'grok-update:0' }))
      .rejects.toMatchObject({ code: 'UNKNOWN_AGENT_SESSION_HISTORY_RECORD' })
  } finally { handle.dispose() }
  for (const control of f.controls) expect(control).not.toHaveBeenCalled()
})

it('rejects a replaced Agent Host identity or a colliding project slug even with readable transcript bytes', async () => {
  const f = await agentHostFixture()
  for (const change of [{ sessionId: 'unrelated' }, { workspacePaths: [f.session.workspacePath + '-'] }]) {
    await writeFile(f.metadata, JSON.stringify({ ...f.identity, ...change }))
    await expect(f.client.sessionHistoryPage(f.session.agentSessionId, f.options)).rejects.toMatchObject({
      code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED'
    })
  }
})

it('observes the first Agent Host write after registration and keeps the original identity on replacement', async () => {
  const f = await agentHostFixture()
  await rm(f.path)
  const events: AgentSessionHistoryObservation[] = []
  const handle = await f.client.observeSessionHistory(f.session.agentSessionId, event => events.push(event), f.options)
  try {
    await writeFile(f.path, jsonl([f.message('user', 'First input')]))
    await vi.waitFor(() => expect(events.some(event => event.kind === 'invalidated')).toBe(true))
    const page = await f.client.sessionHistoryPage(f.session.agentSessionId, f.options)
    expect(page.items).toMatchObject([{ kind: 'user-message', contentParts: [{ text: 'First input' }] }])
    await writeFile(f.metadata, JSON.stringify({ ...f.identity, sessionId: 'other' }))
    await expect(f.client.sessionHistoryPage(f.session.agentSessionId, f.options)).rejects.toMatchObject({
      code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED'
    })
  } finally { handle.dispose() }
})
