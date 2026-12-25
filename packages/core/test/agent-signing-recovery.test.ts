import { execFile } from 'node:child_process'
import { lstat, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxCreationAuthority, agentSignerFingerprint, mintAgentSigner } from '../src/agent-creation-authority.js'
import { inspectSessionRuntimeAddress } from '../src/agent-session-database.js'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { AgentMuxSigningRecovery } from '../src/agent-signing-recovery.js'
import { AgentMuxRpcService } from '../src/public-rpc-service.js'
import { AgentMuxStorageRecovery, hashRecoveryFile } from '../src/storage-recovery.js'
import { semanticRecoverySource } from '../src/storage-recovery-sources.js'
import { headlessFixture } from './helpers/headless-runtime-fixture.js'

const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

it.each([false, true])('continues the same candidate across interrupted custody and binding publication (previous binding %s)', async bound => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'amx-signing-repair-'))
  cleanups.push(() => rm(stateDirectory, { recursive: true, force: true }))
  const storePath = join(stateDirectory, 'sessions.sqlite'), store = new AgentMuxFileAgentSessionStore(storePath)
  const previous = bound ? mintAgentSigner('original-runtime').publicKey : null
  let address = await store.initializeRuntimeAddress(async () => ({ runtimeId: 'original-runtime', signerPublicKey: previous }))
  const backup = new AgentMuxStorageRecovery(join(stateDirectory, 'recovery'), address.runtimeId, [])
  cleanups.push(() => backup.dispose())
  const recovery: AgentMuxSigningRecovery = new AgentMuxSigningRecovery({ stateDirectory, storePath }, store, () => address,
    current => { address = current }, () => backup, () => signer)
  const signer = new AgentMuxCreationAuthority({ stateDirectory, runtimeId: address.runtimeId, requireOriginalIdentity: true,
    expectedPublicKey: () => address.signerPublicKey ?? undefined, recoveryIdentity: () => recovery.boundSigner() })
  const input = { operationId: 'original-replacement', runtimeId: address.runtimeId, expectedFingerprint: previous && agentSignerFingerprint(previous) }
  const commit = store.commitSignerReplacement.bind(store)
  vi.spyOn(store, 'commitSignerReplacement').mockRejectedValueOnce(Error('before binding')).mockImplementationOnce(async change => {
    await commit(change)
    throw Error('after binding')
  })
  expect((await recovery.inspect()).state).toBe('missing')
  await expect(recovery.replace(input)).rejects.toThrow('before binding')
  expect(await inspectSessionRuntimeAddress(storePath)).toEqual(address)
  expect((await recovery.inspect()).operation).toMatchObject({ operationId: input.operationId, state: 'pending' })
  await expect(recovery.replace({ ...input, operationId: 'concurrent-replacement' })).rejects.toMatchObject({ code: 'STALE_SIGNING_RECOVERY' })
  await expect(signer.identity()).rejects.toMatchObject({ code: 'AGENT_CREATION_AUTHORITY_INVALID' })
  await expect(recovery.replace(input)).rejects.toThrow('after binding')
  await expect(lstat(join(stateDirectory, 'agent-creation-identity.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await signer.authorityHistory()).events).toEqual([])
  address = (await inspectSessionRuntimeAddress(storePath))!
  const committed = await store.signerReplacement(input.operationId)
  expect(committed?.publicKey).toBe(address.signerPublicKey)
  const complete = await recovery.replace(input)
  expect(complete).toMatchObject({ runtimeId: input.runtimeId, state: 'available', operation: { operationId: input.operationId, state: 'complete' } })
  expect((await signer.identity()).publicKey).toBe(committed?.publicKey)
  expect(await recovery.replace(input)).toEqual(complete)
  const history = await signer.authorityHistory()
  expect(history.comparison).toEqual({ added: 0, missing: 0, changed: 0 })
  expect(history.events).toMatchObject([
    { purpose: 'signer', kind: bound ? 'updated' : 'observed', fingerprint: complete.fingerprint, previousFingerprint: input.expectedFingerprint }
  ])
  await expect(recovery.replace({ ...input, operationId: 'another-replacement' })).rejects.toMatchObject({ code: 'STALE_SIGNING_RECOVERY' })
})

it('preserves a matching backup, rejects nonlocal replacement and checks the current binding on restore', async () => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'amx-signing-source-'))
  cleanups.push(() => rm(stateDirectory, { recursive: true, force: true }))
  const storePath = join(stateDirectory, 'sessions.sqlite'), store = new AgentMuxFileAgentSessionStore(storePath)
  const runtimeId = 'original-runtime', signerPath = join(stateDirectory, 'agent-creation-identity.json')
  const original = mintAgentSigner(runtimeId)
  const address = await store.initializeRuntimeAddress(async () => ({ runtimeId, signerPublicKey: original.publicKey }))
  const signer = new AgentMuxCreationAuthority({ stateDirectory, runtimeId, requireOriginalIdentity: true, expectedPublicKey: original.publicKey })
  let restoreBinding = original.publicKey
  const backupDirectory = join(stateDirectory, 'recovery')
  const source = semanticRecoverySource(stateDirectory, backupDirectory, [signerPath], runtimeId, () => restoreBinding)
  const backup = new AgentMuxStorageRecovery(backupDirectory, runtimeId, [source])
  cleanups.push(() => backup.dispose())
  const recovery = new AgentMuxSigningRecovery({ stateDirectory, storePath }, store, () => address, () => {}, () => backup, () => signer)
  await writeFile(signerPath, JSON.stringify(original), { mode: 0o600 })
  const generation = await backup.capture()
  await unlink(signerPath)
  const view = await recovery.inspect()
  expect(view).toMatchObject({ state: 'recoverable', recoveryGenerationIds: [generation.generationId] })
  const input = { operationId: 'replace-original', runtimeId, expectedFingerprint: view.fingerprint }
  await expect(recovery.replace(input)).rejects.toMatchObject({ code: 'STALE_SIGNING_RECOVERY' })
  const rpc = new AgentMuxRpcService({ signingRecovery: recovery })
  const principal = { kind: 'user' as const, id: 'owner' }
  for (const context of [{ transport: 'http' as const, principal },
    { transport: 'unix' as const, principal, caller: { agentSessionId: 'agent', capability: 'agent' } }]) {
    await expect(rpc.call('storage.signing.replace', input, context)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  }
  const originalBytes = join(stateDirectory, 'old-copy')
  await writeFile(originalBytes, JSON.stringify(original), { mode: 0o600 })
  const prepared = { id: 'agent-creation-identity.json', operationId: 'restore-original', target: signerPath, file: originalBytes, kind: 'file' as const,
    capturedAt: 1, ...(await hashRecoveryFile(originalBytes)) }
  restoreBinding = mintAgentSigner(runtimeId).publicKey
  expect(await source.restoreMissing!(prepared)).toBe('conflict')
  await expect(lstat(signerPath)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('uses the original Unix CLI and keeps the original Agent and terminal across replacement and Core relaunch', async () => {
  const f = await headlessFixture()
  cleanups.push(f.cleanup)
  const client = await f.client()
  const run = await client.createTerminal({ createOperationId: 'keep-terminal', workspacePath: f.root,
    command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'] })
  const runtime = f.owner.runtimeId
  const originalNative = f.owner.ctxmux?.instanceId
  const original = await client.createAgent({ providerId: 'codex', executorId: 'codex', workspacePath: f.root, injectAgentMuxGuide: false,
    createOperationId: 'keep-agent', commandOverride: resolve(import.meta.dirname, 'fixtures/fake-codex-cli.mjs'), inputRuntimeId: runtime })
  await client.dispose()
  const cli = promisify(execFile)
  const command = async (...args: string[]) => {
    const { stdout } = await cli(resolve(import.meta.dirname, '../bin/amux'), ['--endpoint', 'unix:' + f.socketPath, ...args], { env: f.env })
    return JSON.parse(stdout)
  }
  const before = await command('route', 'identity')
  const directory = join(f.root, 's')
  await Promise.all(['agent-creation-identity.json', 'agent-creation-identity.json.original'].map(name => unlink(join(directory, name))))
  const started = await command('storage', 'signing', 'inspect')
  expect(started.result).toMatchObject({ runtimeId: runtime, state: 'missing', fingerprint: before.result.fingerprint })
  const input = { operationId: 'user-approved-replacement', runtimeId: runtime, expectedFingerprint: started.result.fingerprint }
  const request = join(f.root, 'signing-request.json')
  await writeFile(request, JSON.stringify(input))
  const result = await command('storage', 'signing', 'replace', '--data', request)
  expect(result.result).toMatchObject({ runtimeId: runtime, state: 'available', operation: { operationId: input.operationId, state: 'complete' } })
  expect(result.result.fingerprint).not.toEqual(before.result.fingerprint)
  await f.restart()
  expect(f.owner).toMatchObject({ runtimeId: runtime, ctxmux: { instanceId: originalNative } })
  expect((await command('storage', 'signing', 'inspect', '--operation-id', input.operationId)).result).toEqual(result.result)
  expect((await command('route', 'identity')).result.fingerprint).toBe(result.result.fingerprint)
  const next = await f.client()
  expect((await next.listRuns()).find(item => item.runId === run.runId)).toMatchObject({ state: 'running', pid: run.pid })
  const attached = await next.reattachAgent(original.agentSessionId, 0, 'terminal')
  expect(attached.attachment.run.runId).toBe(original.run.runId)
}, 60_000)
