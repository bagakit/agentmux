import { execFile } from 'node:child_process'
import { readdir, rename } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { mintAgentSigner } from '../src/agent-creation-authority.js'
import { parseAuthorityHistory } from '../src/agent-authority-history.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { headlessFixture } from './helpers/headless-runtime-fixture.js'

it('retains distinct approvals and the first observed absence through a private Core restart and CLI pagination', async () => {
  const scope = await headlessFixture({ cli: true })
  const history = async (...args: string[]) => {
    const result = await promisify(execFile)(process.execPath,
      [resolve(import.meta.dirname, '../bin/amux'), 'storage', 'authority', 'history', ...args], { env: scope.env })
    return parseAuthorityHistory(JSON.parse(result.stdout).result)
  }
  try {
    const source = mintAgentSigner('other-runtime'), runtimeId = scope.owner.runtimeId
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: scope.socketPath } })
    try {
      const baseline = await client.call('storage.authority.history', {})
      expect(baseline).toMatchObject({ runtimeId, history: 'available', comparison: { missing: 0 } })
      expect(baseline.events).toEqual(expect.arrayContaining([
        expect.objectContaining({ purpose: 'mesh-peer', kind: 'observed' }),
        expect.objectContaining({ purpose: 'signer', kind: 'observed' })
      ]))
      const { authority } = await client.call('settings.hosts.trusted-sources', { hostId: 'local' })
      const input = { targetRuntimeId: runtimeId, targetKeyFingerprint: authority.fingerprint,
        sourceRuntimeId: source.runtimeId, publicKey: source.publicKey }
      await client.call('settings.hosts.trust-source', { hostId: 'local', input })
      await client.call('settings.hosts.trust-message-source', { hostId: 'local', input })
    } finally { await client.dispose() }
    const page = await history('--limit', '1')
    expect(page.events).toMatchObject([{ purpose: 'agent-message', kind: 'approved', sourceRuntimeId: source.runtimeId }])
    expect(page.nextBefore).toBe(page.events[0]!.sequence)
    const older = await history('--before', String(page.nextBefore), '--limit', '1')
    expect(older.events).toMatchObject([{ purpose: 'agent-creation', kind: 'approved', sourceRuntimeId: source.runtimeId }])
    const folder = join(scope.env.AGENTMUX_STATE_DIRECTORY!, 'agent-message-trusted-sources')
    const filename = (await readdir(folder)).find(name => name.endsWith('.json'))!
    await rename(join(folder, filename), join(scope.root, 'retained-test-pin'))
    const delta = await history()
    expect(delta.comparison).toEqual({ added: 0, changed: 0, missing: 1 })
    expect(delta.events[0]).toEqual(page.events[0])
    await scope.restart()
    const after = await history()
    expect(after.runtimeId).toBe(runtimeId)
    expect(after.events[0]).toMatchObject({ purpose: 'agent-message', kind: 'missing',
      previousFingerprint: page.events[0]!.fingerprint, fingerprint: null })
    expect(after.events.slice(1)).toEqual(delta.events)
    expect(await readdir(folder)).toEqual([])
    for (const secret of [source.publicKey, source.privateKey, scope.root]) expect(JSON.stringify(after)).not.toContain(secret)
  } finally { await scope.cleanup() }
}, 90000)
