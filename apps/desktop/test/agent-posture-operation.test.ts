// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentMuxError, AgentProviderRegistry } from '@agentmux/core'
import { postureChoice, postureControlDigest, type PostureReceipt, type PostureSet } from '@agentmux/core/agent-posture'
import { RuntimeController } from '../src/main/runtime-controller'
import { api } from '../src/renderer/src/lib/api'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { WORKBENCH_USER_STATE_KEY } from '../src/renderer/src/lib/workbench-user-storage'
import { useAppStore } from '../src/renderer/src/store'
import { composerSession } from './helpers/composer-dom-fixture'

const initial = useAppStore.getState()
beforeEach(() => { localStorage.removeItem(WORKBENCH_USER_STATE_KEY) })
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useAppStore.setState(initial, true)
})

function mountHostRoute(hostId: string, forwardRpc: (method: string, params: unknown, context: unknown) => Promise<unknown>) {
  const decoy = vi.fn()
  const runtime = Object.assign(Object.create(RuntimeController.prototype), {
    hosts: new Map([
      [hostId, { client: { connect: vi.fn(), forwardRpc }, activeOperations: 0, operationRevision: 0 }],
      ['local', { client: { connect: vi.fn(), forwardRpc: decoy }, activeOperations: 0, operationRevision: 0 }]
    ]),
    hostSignatures: new Map(), hostReconfigurationReservations: new Set()
  }) as RuntimeController
  const bridge = vi.spyOn(api.sessions, 'setPosture').mockImplementation(runtime.setPosture.bind(runtime))
  return { bridge, decoy }
}

it('reads only the original Desktop posture operation after its apply receipt is lost and the workface is rehydrated with a refreshed catalog', async () => {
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
  const refreshed = { ...declaration, modes: [{ id: 'baseline', label: 'Updated baseline' }, declaration.modes[1]!] }
  const sameMode = postureChoice(session.providerId, refreshed, 'selected')
  const otherMode = postureChoice(session.providerId, refreshed, 'baseline')
  expect(sameMode.expectedControlDigest).not.toBe(choice.expectedControlDigest)
  let advertised = declaration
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
      const receipt: PostureReceipt = {
        action: 'agent-posture', operationId: request.operationId, target: request.target,
        controlId: request.controlId, modeId: request.modeId, actor: { kind: 'user', id: 'private-user' },
        phase: 'settled', outcome: 'applied', diskDurability: 'confirmed', nativeOperationId: 'one-native-write',
        runtime: { runtimeId: target.runtimeId, instanceId: 'runtime-instance', buildIdentity: 'fixture-build', protocolVersion: 1 },
        acknowledgement: { runId: control.run.runId, appliedByteRange: { startByte: 0, endByte: 1 }, acceptedThroughByte: 1 }
      }
      if (request.modeId === otherMode.modeId) return receipt
      dispatched.resolve(receipt)
      await loseReply.promise
      throw new Error('Original apply reply lost')
    }
    if (method === 'agent.posture.inspect') {
      if (!(params as { operationId?: unknown }).operationId) return {
        kind: 'declaration', target, control: advertised, controlDigest: postureControlDigest(advertised), currentMode: { status: 'unknown' }
      }
      const receipt = await dispatched.promise
      operationReads++
      const operation = operationReads === 1 ? null : operationReads === 2 ? { ...receipt, modeId: 'baseline' } : receipt
      return { kind: 'operation', agentSessionId: control.agentSessionId, operationId: receipt.operationId, operation }
    }
    throw new Error('Unexpected original host method ' + method)
  })
  const { bridge, decoy } = mountHostRoute(control.hostId, forwardRpc)
  const selectMode = () => useAppStore.getState().setPosture(control, choice)

  const initialResult = expect(selectMode()).rejects.toThrow('Original apply reply lost')
  const delivered = await dispatched.promise
  const alreadyPending = expect(selectMode()).rejects.toThrow('Original apply reply lost')
  expect(bridge).toHaveBeenCalledOnce()
  loseReply.resolve()
  await Promise.all([initialResult, alreadyPending])
  expect(useAppStore.getState().error).toContain(delivered.operationId)
  const saved = JSON.parse(localStorage.getItem(WORKBENCH_USER_STATE_KEY)!).state
  expect(saved).toMatchObject({ agentComposerDrafts: drafts, postureOperationIds: expect.any(Object) })
  const rehydrated = useAppStore.persist.getOptions().merge!(structuredClone(saved), { ...initial, sessions, tabs: { [tab.id]: tab } })
  useAppStore.setState(rehydrated, true)
  advertised = refreshed
  const recheck = () => useAppStore.getState().setPosture(control, sameMode)
  const doubleClick = await Promise.allSettled([recheck(), recheck()])
  expect(bridge.mock.calls).toEqual([[control, choice, delivered.operationId, 'apply'], [control, sameMode, delivered.operationId, 'inspect']])
  expect(doubleClick).toEqual(Array.from({ length: 2 }, () => ({ status: 'rejected', reason: expect.objectContaining({ message: expect.stringContaining('receipt is still unconfirmed') }) })))

  await expect(useAppStore.getState().setPosture(control, otherMode)).resolves.toBeUndefined()
  const otherOperationId = bridge.mock.calls[2]![2]
  expect(otherOperationId).not.toBe(delivered.operationId)
  await expect(recheck()).rejects.toThrow('different mode receipt')
  await expect(recheck()).resolves.toBeUndefined()

  expect(bridge.mock.calls).toEqual([
    [control, choice, delivered.operationId, 'apply'],
    [control, sameMode, delivered.operationId, 'inspect'],
    [control, otherMode, otherOperationId, 'apply'],
    [control, sameMode, delivered.operationId, 'inspect'],
    [control, sameMode, delivered.operationId, 'inspect']
  ])
  const localRoute = { hostId: 'local', agentSessionId: control.agentSessionId }
  const transport = { transport: 'unix' }
  const exactInspection = { ...localRoute, operationId: delivered.operationId }
  expect(forwardRpc.mock.calls).toEqual([
    ['agent.posture.inspect', { ...localRoute, expectedRun: control.run }, transport, undefined],
    ['agent.posture.set', { target, operationId: delivered.operationId,
      controlId: choice.controlId, modeId: choice.modeId, expectedControlDigest: choice.expectedControlDigest }, transport, undefined],
    ['agent.posture.inspect', exactInspection, transport, undefined],
    ['agent.posture.inspect', { ...localRoute, expectedRun: control.run }, transport, undefined],
    ['agent.posture.set', { target, operationId: otherOperationId,
      controlId: otherMode.controlId, modeId: otherMode.modeId, expectedControlDigest: otherMode.expectedControlDigest }, transport, undefined],
    ['agent.posture.inspect', exactInspection, transport, undefined],
    ['agent.posture.inspect', exactInspection, transport, undefined]
  ])
  expect(decoy).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts).toEqual(drafts)
  expect(useAppStore.getState().sessions).toBe(sessions)
  expect(useAppStore.getState().tabs[tab.id]).toBe(tab)
})

it('keeps the draft and original Run when its posture reference cannot be saved before dispatch', async () => {
  const session = composerSession('unsaved-posture-session')
  const draft = { [session.id]: 'Original unsent draft' }
  useAppStore.setState({ sessions: [session], agentComposerDrafts: draft })
  const getItem = localStorage.getItem.bind(localStorage)
  vi.stubGlobal('localStorage', { getItem, setItem() { throw new Error('Workbench storage is unavailable') } })
  const bridge = vi.spyOn(api.sessions, 'setPosture')
  const choice = postureChoice(session.providerId, { id: 'example', label: 'Mode', modes: [{ id: 'ask', label: 'Ask' }] }, 'ask')

  await expect(useAppStore.getState().setPosture(session.control, choice)).rejects.toThrow('could not be saved before dispatch')
  expect(bridge).not.toHaveBeenCalled()
  expect(useAppStore.getState().postureOperationIds).toEqual({})
  expect(useAppStore.getState().agentComposerDrafts).toBe(draft)
  expect(useAppStore.getState().sessions[0]).toBe(session)
})

it.each(['available', 'unavailable'] as const)('a stale-mode refusal reads the %s original Host catalog without applying again', async catalogStatus => {
  const session = composerSession('stale-posture-session')
  const control = { ...session.control, hostId: 'original-host-route' }
  const original = { hostId: 'local', agentSessionId: control.agentSessionId }
  const target = { ...original, runtimeId: 'original-runtime', expectedRun: control.run, providerId: session.providerId }
  const declaration = { id: 'private-controls', label: 'Modes', modes: [
    { id: 'baseline', label: 'Baseline' }, { id: 'selected', label: 'Previous option' }
  ] }
  const current = { ...declaration, modes: [{ id: 'baseline', label: 'Baseline' }, { id: 'new', label: 'Current option' }] }
  const provider = new AgentProviderRegistry().get(session.providerId).catalog
  const oldCatalog = [{ ...provider, postureControl: declaration }]
  const otherCatalog = [provider]
  const newCatalog = [{ ...provider, postureControl: current }]
  useAppStore.setState({ providerCatalog: otherCatalog, providerCatalogsByHost: { local: otherCatalog, [control.hostId]: oldCatalog } })
  const choice = postureChoice(session.providerId, declaration, 'selected')
  const forwardRpc = vi.fn()
    .mockResolvedValueOnce({ kind: 'declaration', target, control: declaration, controlDigest: choice.expectedControlDigest, currentMode: { status: 'unknown' } })
    .mockRejectedValueOnce(new AgentMuxError('Original declaration has changed', 'STALE_POSTURE_CONTROL'))
  if (catalogStatus === 'available') forwardRpc.mockResolvedValueOnce({ catalog: newCatalog })
  else forwardRpc.mockRejectedValueOnce(new Error('Original Host catalog observation failed'))
  const { bridge, decoy } = mountHostRoute(control.hostId, forwardRpc)

  await expect(useAppStore.getState().setPosture(control, choice)).rejects.toThrow(
    catalogStatus === 'available' ? 'Choose from its current options' : 'Its current options are unavailable'
  )

  expect(bridge).toHaveBeenCalledExactlyOnceWith(control, choice, expect.any(String), 'apply')
  const operationId = bridge.mock.calls[0]![2]
  expect(forwardRpc.mock.calls).toEqual([
    ['agent.posture.inspect', { ...original, expectedRun: control.run }, { transport: 'unix' }, undefined],
    ['agent.posture.set', { target, operationId, controlId: choice.controlId, modeId: choice.modeId,
      expectedControlDigest: choice.expectedControlDigest }, { transport: 'unix' }, undefined],
    ['agent.provider.ls', { hostId: 'local' }, {}, undefined]
  ])
  expect(decoy).not.toHaveBeenCalled()
  expect(useAppStore.getState().providerCatalogsByHost[control.hostId]).toEqual(catalogStatus === 'available' ? newCatalog : oldCatalog)
  expect(useAppStore.getState().providerCatalogsByHost.local).toBe(otherCatalog)
  expect(useAppStore.getState().providerCatalog).toBe(otherCatalog)
})
