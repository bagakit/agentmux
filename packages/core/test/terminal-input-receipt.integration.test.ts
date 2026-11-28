import { rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { headlessFixture, until } from './helpers/headless-runtime-fixture.js'
import { runCompiledObjectCli } from './helpers/object-cli-rpc.js'

const scopes: Awaited<ReturnType<typeof headlessFixture>>[] = []
afterEach(async () => { for (const scope of scopes.splice(0)) await scope.cleanup() })

it.each(['before-write', 'after-write'] as const)(
  'keeps the original Run and does not replay input when the receipt is lost %s',
  async fault => {
    const scope = await headlessFixture({
      ownerEntry: resolve(import.meta.dirname, 'fixtures/terminal-input-receipt-owner.mjs')
    })
    scopes.push(scope)
    const client = await scope.client()
    const semanticOwner = scope.owner.ownerInstanceId
    const run = await client.createTerminal({
      createOperationId: 'receipt-test-create',
      workspacePath: scope.root,
      command: process.execPath,
      args: ['-e', 'process.stdin.setRawMode(true); process.stdin.on("data", b => process.stdout.write(b)); process.stdout.write("ready:")']
    })
    const output = async () => (await client.readRunReplay(run)).replay.map(part => part.data).join('')
    await until(output, value => value === 'ready:', 'raw terminal reading its original PTY')
    const connect = () => connectAgentMuxRpc({ endpoint: { transport: 'unix', path: scope.socketPath } })
    const rpc = await connect()
    const listed = await rpc.call('terminal.ls', { hostId: 'local' })
    expect(listed.items.map(item => item.target.run.runId)).toEqual([run.runId])
    const target = listed.items[0]!.target
    const terminal = await rpc.call('terminal.inspect', { target })
    expect(terminal.run).toMatchObject({ runId: run.runId, acceptedInputBytes: 0, state: 'running' })
    expect(terminal.run.pid).toBeGreaterThan(0)
    const original = {
      target, operationId: 'receipt-test-original', ownerInstanceId: terminal.runtime.instanceId,
      expectedByte: 0, dataBase64: Buffer.from('original|').toString('base64')
    }
    const path = join(scope.env.AGENTMUX_STATE_DIRECTORY!, 'lose-terminal-input-receipt')
    let originalReceipt
    try {
      await writeFile(path, fault)
      originalReceipt = await rpc.call('terminal.input', original)
      expect(originalReceipt).toMatchObject({ phase: 'settled', outcome: 'unknown', acknowledgement: null })
      expect(originalReceipt.nativeOperationId).toBeTruthy()
    } finally {
      await rm(path, { force: true })
      await rpc.dispose()
    }

    const restarted = await scope.restart()
    expect(restarted.owner.ownerInstanceId).not.toBe(semanticOwner)
    expect(restarted.owner.ctxmux?.instanceId).toBe(terminal.runtime.instanceId)
    const reconnected = await connect()
    try {
      const appliedBeforeLoss = fault === 'after-write' ? 'original|' : ''
      const laterInput = 'subsequent-input|'
      const later = await reconnected.call('terminal.input', {
        ...original, operationId: 'receipt-test-subsequent', expectedByte: appliedBeforeLoss.length,
        dataBase64: Buffer.from(laterInput).toString('base64')
      })
      const cursor = appliedBeforeLoss.length + laterInput.length
      expect(later).toMatchObject({
        outcome: 'applied', acknowledgement: { appliedByteRange: { startByte: appliedBeforeLoss.length, endByte: cursor } }
      })

      const query = { hostId: target.hostId, run: target.run, runtimeId: target.runtimeId, operationId: original.operationId }
      const inspected = await reconnected.call('terminal.operation.inspect', query)
      expect(inspected.operation).toMatchObject({
        operationId: original.operationId, nativeOperationId: originalReceipt.nativeOperationId, target
      })
      if (fault === 'after-write') {
        expect(inspected.operation).toMatchObject({
          outcome: 'applied', diskDurability: 'confirmed',
          acknowledgement: { kind: 'input', runId: run.runId,
            appliedByteRange: { startByte: 0, endByte: appliedBeforeLoss.length }, acceptedThroughByte: appliedBeforeLoss.length }
        })
      } else {
        expect(inspected.operation).toMatchObject({ outcome: 'unknown', acknowledgement: null })
      }
      const cli = await runCompiledObjectCli([
        '--endpoint', 'unix:' + scope.socketPath, 'terminal', 'operation', 'inspect', '--host', target.hostId,
        '--runtime', target.runtimeId, '--run', run.runId, '--operation-id', original.operationId
      ], scope.env)
      expect(cli.code, cli.stderr).toBe(0)
      expect(JSON.parse(cli.stdout).result).toEqual(inspected)

      const final = await reconnected.call('terminal.inspect', { target })
      expect(final.run).toMatchObject({ pid: terminal.run.pid, state: 'running', acceptedInputBytes: cursor })
      expect(await until(output, value => value.includes(laterInput), 'subsequent PTY input')).toBe('ready:' + appliedBeforeLoss + laterInput)

      if (fault === 'after-write') {
        await scope.restart()
        const cold = await connect()
        try {
          await scope.stopNativeDaemon()
          const persisted = await cold.call('terminal.operation.inspect', query)
          expect(persisted.operation).toEqual({ ...inspected.operation, diskDurability: 'unconfirmed' })
        } finally { await cold.dispose() }
      }
    } finally {
      await reconnected.dispose()
    }
  }, 45_000
)
