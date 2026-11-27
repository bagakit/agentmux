// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { postureChoice, type PostureReceipt, type PostureSet } from '@agentmux/core/agent-posture'
import { RuntimeController } from '../src/main/runtime-controller'
import { api } from '../src/renderer/src/lib/api'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { useAppStore } from '../src/renderer/src/store'
import { composerSession } from './helpers/composer-dom-fixture'

const initial = useAppStore.getState()
afterEach(() => {
  vi.restoreAllMocks()
  useAppStore.setState(initial, true)
})

it('reads only the original Desktop posture operation after its apply receipt is lost', async () => {
  const session = composerSession('original-posture-session')
  const control = { ...session.control, hostId: 'original-host-route' }
  const target = {
    hostId: 'local', runtimeId: 'original-runtime', agentSessionId: control.agentSessionId,
    expectedRun: control.run, providerId: session.providerId
  }
  const declaration = { id: 'private-controls', label: 'Modes', modes: [
    { id: 'baseline', label: 'Baseline' }, { id: 'selected', label: 'Selected' }
  ] }
  const choice = postureChoice(session.providerId, declaration, 'selected')
  const tab = createWorkbenchTab('original-posture-tab', {
    kind: 'agent', phase: 'attached', workspaceId: 'workspace', regionId: 'original-posture-region', sessionId: session.id
  })
  const drafts = { [session.id]: 'Keep the original unsent draft' }
  const sessions = [{ ...session, hostId: control.hostId, control }]
  useAppStore.setState({ sessions, tabs: { [tab.id]: tab }, agentComposerDrafts: drafts, error: null })

  const dispatched = Promise.withResolvers<PostureReceipt>()
  const loseReply = Promise.withResolvers<void>()
  let operationReads = 0
  const forwardRpc = vi.fn(async (method: string, params: unknown, _context: unknown) => {
    if (method === 'agent.posture.set') {
      const request = params as PostureSet
      dispatched.resolve({
        action: 'agent-posture', operationId: request.operationId, target: request.target,
        controlId: request.controlId, modeId: request.modeId, actor: { kind: 'user', id: 'private-user' },
        phase: 'settled', outcome: 'applied', diskDurability: 'confirmed', nativeOperationId: 'one-native-write',
        runtime: { runtimeId: target.runtimeId, instanceId: 'runtime-instance', buildIdentity: 'fixture-build', protocolVersion: 1 },
        acknowledgement: { runId: control.run.runId, appliedByteRange: { startByte: 0, endByte: 1 }, acceptedThroughByte: 1 }
      })
      await loseReply.promise
      throw new Error('Original apply reply lost')
    }
    if (method === 'agent.posture.inspect') {
      if (!(params as { operationId?: unknown }).operationId) return {
        kind: 'declaration', target, control: declaration, controlDigest: choice.expectedControlDigest, currentMode: { status: 'unknown' }
      }
      const receipt = await dispatched.promise
      operationReads++
      const operation = operationReads === 1 ? null : operationReads === 2 ? { ...receipt, modeId: 'baseline' } : receipt
      return { kind: 'operation', agentSessionId: control.agentSessionId, operationId: receipt.operationId, operation }
    }
    throw new Error('Unexpected original host method ' + method)
  })
  const decoy = vi.fn()
  const runtime = Object.assign(Object.create(RuntimeController.prototype), {
    hosts: new Map([
      [control.hostId, { client: { connect: vi.fn(), forwardRpc }, activeOperations: 0, operationRevision: 0 }],
      ['local', { client: { connect: vi.fn(), forwardRpc: decoy }, activeOperations: 0, operationRevision: 0 }]
    ]),
    hostSignatures: new Map(), hostReconfigurationReservations: new Set()
  }) as RuntimeController
  const bridge = vi.spyOn(api.sessions, 'setPosture').mockImplementation(runtime.setPosture.bind(runtime))
  const selectMode = () => useAppStore.getState().setPosture(control, choice)

  const initialResult = expect(selectMode()).rejects.toThrow('Original apply reply lost')
  const delivered = await dispatched.promise
  const alreadyPending = expect(selectMode()).rejects.toThrow('Original apply reply lost')
  expect(bridge).toHaveBeenCalledOnce()
  loseReply.resolve()
  await Promise.all([initialResult, alreadyPending])
  expect(useAppStore.getState().error).toContain(delivered.operationId)
  await expect(selectMode()).rejects.toThrow('receipt is still unconfirmed')
  await expect(selectMode()).rejects.toThrow('different mode receipt')
  await expect(selectMode()).resolves.toBeUndefined()

  expect(bridge.mock.calls).toEqual([
    [control, choice, delivered.operationId, 'apply'],
    [control, choice, delivered.operationId, 'inspect'],
    [control, choice, delivered.operationId, 'inspect'],
    [control, choice, delivered.operationId, 'inspect']
  ])
  const localRoute = { hostId: 'local', agentSessionId: control.agentSessionId }
  const transport = { transport: 'unix' }
  const exactInspection = { ...localRoute, operationId: delivered.operationId }
  expect(forwardRpc.mock.calls).toEqual([
    ['agent.posture.inspect', { ...localRoute, expectedRun: control.run }, transport, undefined],
    ['agent.posture.set', { target, operationId: delivered.operationId,
      controlId: choice.controlId, modeId: choice.modeId, expectedControlDigest: choice.expectedControlDigest }, transport, undefined],
    ['agent.posture.inspect', exactInspection, transport, undefined],
    ['agent.posture.inspect', exactInspection, transport, undefined],
    ['agent.posture.inspect', exactInspection, transport, undefined]
  ])
  expect(decoy).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
  expect(useAppStore.getState().sessions).toBe(sessions)
  expect(useAppStore.getState().tabs[tab.id]).toBe(tab)
})
