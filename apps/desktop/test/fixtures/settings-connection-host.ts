import { expect, vi } from 'vitest'
import { connectAgentMuxRpc } from '@agentmux/core'
import type { ConnectionHostIpc } from '../../src/main/connection-host-ipc'
import { registerConnectorIpc } from '../../src/main/connector-ipc'
import { api } from '../../src/renderer/src/lib/api'
import { useAppStore } from '../../src/renderer/src/store'
import { unwrapSessionInputOperationResult } from '../../src/shared/session-input-result'
import { composerConfig } from '../helpers/composer-dom-fixture'

/** Mounted Settings awaits the original Workbench writer before sending an effect. */
export async function startConnectionWorkbench() {
  localStorage.removeItem('agentmux-workbench-v1')
  vi.spyOn(api.config, 'get').mockResolvedValue(composerConfig)
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: [], recoveryCandidates: [] })
  await useAppStore.persist.rehydrate()
  const stop = await useAppStore.getState().initialize()
  stop()
  useAppStore.setState({ botTaskSelections: {} })
}

/** A single controlled route through registered Main IPC and the real Unix Core server. */
export async function openSettingsConnectionHost(path: string, runtimeId: string, ownerInstanceId?: string) {
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path } })
  const original = { hostId: 'local', runtimeId }
  const runtime: ConnectionHostIpc = {
    connectionHostingTarget: async source => {
      if (typeof source === 'string') expect(source).toBe(original.hostId)
      else if (source) expect(source.runtimeId).toBe(original.runtimeId)
      return { ...original }
    },
    callConnectionHost: async (target, method, input) => {
      expect(target).toEqual(original)
      return await rpc.call(method, input, ownerInstanceId ? { runtimeFence: { runtimeId, ownerInstanceId } } : {})
    },
    watchConnectionMetadata: async (target, handlers) => {
      expect(target).toEqual(original)
      return await rpc.subscribe('connection.metadata.watch', {}, handlers)
    }
  }
  const handlers = new Map<string, (...args: any[]) => Promise<any>>()
  const registration = registerConnectorIpc({ runtime, handleWithEvent: (channel, handler) => handlers.set(channel, handler),
    metadata: { publish() {}, observation() {} } })
  const invoke = (name: string, ...args: unknown[]) => handlers.get('connections:' + name)!({}, ...args)
  vi.spyOn(api.connections, 'hostingTarget').mockImplementation(source => invoke('hostingTarget', source))
  vi.spyOn(api.connections, 'storeCredential').mockImplementation((input, target) => invoke('storeCredential', input, target))
  vi.spyOn(api.connections, 'identifyCredential').mockImplementation((input, target) => invoke('identifyCredential', input, target))
  vi.spyOn(api.connections, 'inspectCredential').mockImplementation((id, target) => invoke('inspectCredential', id, target))
  const call: typeof api.connections.call = async (method, input, target) =>
    unwrapSessionInputOperationResult(await invoke('call', method, input, target))
  return { call, async close() { registration.dispose(); await rpc.dispose() } }
}
