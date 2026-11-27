import { afterEach, expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { DurableAgentMuxMessageQueue } from '../src/agent-global-message-queue.js'
import type { AgentInputWaitReason } from '../src/agent-input-wait.js'
import { newDeliveryLogId, type DeliveryFailure } from '../src/delivery-attempt.js'
import { AgentMuxRpcService } from '../src/public-rpc-service.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.unstubAllEnvs() })

const stack = 'Can still observe\n    at 栈 frame\uD800\n'.repeat(32)
const cause = 'Original cause\n    at cause frame\r\n'.repeat(32)
const deepest = 'Original nested cause\n    at inner frame\t\n'.repeat(32)
const error = (): DeliveryFailure => ({ name: 'Error', message: 'Original wait', code: 'WAIT', logId: newDeliveryLogId(), stack,
  cause: { name: 'Error', message: 'Underlying reason', detail: 'Original detail', stack: cause,
    cause: { name: 'Error', message: 'Inner observation', stack: deepest } } })
const direct = (failure: DeliveryFailure): AgentInputWaitReason => ({ phase: 'service', reason: 'observation-failed', wake: 'explicit-rejoin', failure })
const native = (failure: DeliveryFailure): AgentInputWaitReason => ({ phase: 'native-environment', reason: 'original-environment-unconfirmed', wake: 'explicit-rejoin',
  mechanism: 'unconfirmed', observation: { phase: 'native-identity', failure } })

async function fixture() {
  const h = await rpcOwnerFixture(['recipient']); cleanup.push(h.close)
  const path = join(h.root, 'messages.ndjson'), queue = new DurableAgentMuxMessageQueue(path)
  const save = (submissionId: string, owner = queue) => {
    const key = { kind: 'prompt' as const, agentSessionId: 'recipient', expectedRun: { runId: 'run-recipient' }, submissionId }
    return owner.savePromptInput({ key, admissionIntent: { kind: 'manual-actor', expectedRun: key.expectedRun }, execution: 'immediate',
      environment: { providerId: 'codex', executorId: 'codex' }, source: { kind: 'prompt', authorHuman: true, prompt: 'Original body' } })
  }
  const original = (await save('original'))!, ref = original.control.ref
  const rpc = new AgentMuxRpcService({ coreClients: h.coreClients })
  const inspect = async (key = ref.key) => (await rpc.call('agent.input.inspect', { key }, { principal: { kind: 'user', id: 'original-person' } })).input
  return { ...h, path, queue, save, ref, inspect }
}

it('keeps every wait log ID, state and original stack across repeated writes and a cold Core read', async () => {
  const h = await fixture(), reasons: AgentInputWaitReason[] = [direct(error())]
  const original = reasons[0]!
  expect(await h.queue.recordInputWaiting(h.ref, original)).toBe(true)
  const [first] = (await h.queue.readJournal()).filter(record => record.kind === 'input-control')

  for (let ordinal = 0; ordinal < 16; ordinal++) {
    const next = ordinal < 8 ? direct(error()) : native(error())
    expect(await h.queue.recordInputWaiting(h.ref, next, { previous: reasons.at(-1)!, signal: new AbortController().signal })).toBe(true)
    reasons.push(next)
  }
  const journal = await new DurableAgentMuxMessageQueue(h.path).readJournal()
  const controls = journal.filter(record => record.kind === 'input-control')
  expect(controls.map(record => [record.sequence, record.control.ref, record.control.state])).toEqual(
    reasons.map((_, index) => [first!.sequence + index, h.ref, 'enabled']))
  expect(controls.map(record => record.control.waiting)).toEqual(reasons)

  const db = new DatabaseSync(h.path, { readOnly: true })
  try {
    const rows = db.prepare("SELECT json FROM records WHERE json_extract(json,'$.kind')='input-control' ORDER BY sequence").all().map(row => String(row.json))
    expect(rows).toHaveLength(reasons.length)
    expect(rows[0]).toBe(JSON.stringify(first))
    expect(rows.slice(1).filter(json => json.includes(JSON.stringify(stack)) || json.includes(JSON.stringify(cause)) || json.includes(JSON.stringify(deepest)))).toHaveLength(0)
    expect(rows.slice(1).map(json => JSON.parse(json).waitingStackSources?.map((source: { sequence: number }) => source.sequence))).toEqual(
      reasons.slice(1).map(() => [first!.sequence, first!.sequence, first!.sequence]))
    expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='input_wait_failure_stacks'").get()).toBeUndefined()
    const inlineBytes = controls.slice(1).reduce((sum, record) => sum + Buffer.byteLength(JSON.stringify(record)), 0)
    const persistedBytes = rows.slice(1).reduce((sum, row) => sum + Buffer.byteLength(row), 0)
    expect(persistedBytes).toBeLessThan(inlineBytes / 3)
    expect(rows.map(json => JSON.parse(json).control.at)).toEqual(controls.map(record => record.control.at))
  } finally { db.close() }

  const loader = fileURLToPath(new URL('./helpers/prompt-receipt-source-loader.mjs', import.meta.url))
  const source = new URL('../src/agent-global-message-queue.ts', import.meta.url).href
  const script = `const { DurableAgentMuxMessageQueue } = await import(${JSON.stringify(source)});
    const queue = new DurableAgentMuxMessageQueue(process.argv[1]);
    process.stdout.write(JSON.stringify(await queue.inspectInput({ key: JSON.parse(process.argv[2]) })))`
  const reopened = await promisify(execFile)(process.execPath, ['--no-warnings', '--experimental-loader', loader, '--input-type=module', '-e',
    script, h.path, JSON.stringify(h.ref.key)])
  expect(JSON.parse(reopened.stdout)).toMatchObject({ intent: { key: h.ref.key }, control: { ref: h.ref, waiting: reasons.at(-1) } })
  expect(await h.inspect()).toMatchObject({ key: h.ref.key, status: 'waiting', control: { waiting: reasons.at(-1) } })
  expect(h.inner.kernel.input).not.toHaveBeenCalled()
})

it('keeps unique stacks inline and allocates fewer SQLite pages for repeated, paired and mixed stacks', async () => {
  const h = await fixture()
  const workloads = [
    { name: 'unique', value: (index: number) => index, linked: 0 },
    { name: 'repeated', value: () => 0, linked: 95 },
    { name: 'paired', value: (index: number) => Math.floor(index / 2), linked: 48 },
    { name: 'mixed', value: (index: number) => index % 4 === 1 ? index - 1 : index, linked: 24 }
  ]
  const pages: number[] = []
  for (const workload of workloads) {
    const queue = new DurableAgentMuxMessageQueue(join(h.root, `${workload.name}.sqlite`))
    const ref = (await h.save('storage-measurement', queue))!.control.ref
    for (let index = 0; index < 96; index++) {
      const suffix = String(workload.value(index)).padStart(4, '0')
      const failure = { name: 'Error', message: 'Original wait', stack: 'x'.repeat(1020) + suffix, logId: newDeliveryLogId() }
      await queue.recordInputWaiting(ref, direct(failure))
    }
    const db = new DatabaseSync(queue.path, { readOnly: true })
    try {
      const facts = db.prepare(`SELECT count(*) AS count,
        sum(json_type(json, '$.waitingStackSources') IS NOT NULL) AS linked,
        sum(json_type(json, '$.control.waiting.failure.stack')='text') AS inline
        FROM records WHERE json_extract(json, '$.kind')='input-control'`).get()
      expect(facts).toEqual({ count: 96, linked: workload.linked, inline: 96 - workload.linked })
      expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='input_wait_failure_stacks'").get()).toBeUndefined()
      pages.push(Number(db.prepare('PRAGMA page_count').get()?.page_count))
    } finally { db.close() }
  }
  const [unique, repeated, paired, mixed] = pages
  expect(repeated).toBeLessThan(paired!)
  expect(paired).toBeLessThan(mixed!)
  expect(mixed).toBeLessThan(unique!)
})

it('restores exact wait evidence and keeps the waiting input readable if a stack is lost', async () => {
  const h = await fixture(), original = error()
  expect(await h.queue.recordInputWaiting(h.ref, native(error()))).toBe(true)
  expect(await h.queue.recordInputWaiting(h.ref, native(original))).toBe(true)
  const [anchor] = (await h.queue.readJournal()).filter(record => record.kind === 'input-control')
  const cut = await h.queue.storageRecoverySource().capture(join(h.root, 'wait-evidence-cut'))
  expect(cut.gaps).toEqual([])
  const journal = cut.members.find(member => member.id === 'journal')!, mutex = cut.members.find(member => member.id === 'mutex')!
  const prepared = await h.queue.prepareRecoveryRestore({ sourcePath: journal.file, sourceMutexPath: mutex.file,
    stagingPath: join(h.root, 'wait-evidence-restore'), operationId: 'wait-evidence-restore', expectedIncarnation: JSON.parse(cut.revision)[0] })
  const member = { ...journal, file: prepared.file, sha256: createHash('sha256').update(await readFile(prepared.file)).digest('hex'),
    originalSHA256: prepared.sourceSHA256, operationId: prepared.operationId }
  await rename(h.path, h.path + '.lost')
  expect(await h.queue.restoreRecoveryMember(member)).toBe('restored')
  expect(await h.inspect()).toMatchObject({ key: h.ref.key, control: { ref: h.ref, waiting: native(original) } })

  const later = (await h.save('new-after-restore'))!, laterFailure = { ...error(), stack: stack + 'New original evidence' }
  expect(await h.queue.recordInputWaiting(later.control.ref, direct(laterFailure))).toBe(true)
  expect(await h.queue.restoreRecoveryMember(member)).toBe('same')

  const db = new DatabaseSync(h.path)
  try {
    expect(db.prepare("UPDATE records SET json=json_remove(json,'$.control.waiting.observation.failure.stack') WHERE sequence=?").run(anchor!.sequence).changes).toBe(1)
  }
  finally { db.close() }
  expect(await h.queue.restoreRecoveryMember(member)).toBe('conflict')
  const { stack: _missing, ...retained } = original
  expect((await h.inspect())?.control.waiting).toEqual(native({ ...retained, truncated: true }))
  expect((await h.inspect(later.intent.key))?.control.waiting).toEqual(direct(laterFailure))
  const damaged = await h.queue.storageRecoverySource().capture(join(h.root, 'incomplete-wait-evidence-cut'))
  expect(damaged.gaps).toContainEqual({ sourceId: 'core.message-intents', memberId: 'journal', code: 'RECOVERY_MESSAGE_PAYLOAD_UNAVAILABLE' })
  expect((await h.client.stopAgentInputWaiting({ ref: h.ref, cancelOperationId: 'stop-with-missing-stack' })).outcome).toBe('stopped-before-dispatch')
  expect((await h.queue.stopInputWaiting(later.control.ref, 'explicit-stop', false)).outcome).toBe('stopped-before-dispatch')
  expect(h.inner.kernel.input).not.toHaveBeenCalled()
})
