import { workbenchProfile } from '@agentmux/host/workbench-profile'
import { localMeshIdentityNamespace } from './local-mesh-namespace.js'
import { lstat, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { AgentMuxError, connectAgentMuxRpc, inspectInstalledRuntimeAddress, type AgentMuxRpcParams } from '@agentmux/core'
import { parseMeshNetworkResult, type MeshNetworkMethod, type MeshNetworkParams, type MeshOwner } from '@agentmux/core/mesh-network'
import { checkInstalledDesktopHost, desktopHostConfiguration, ensureDesktopHost } from './desktop-host.js'
import type { NodeOwnerMethod } from '../shared/node-publishing.js'

async function ensurePrivateDirectory(path: string): Promise<void> {
  await mkdir(path, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error })
  const entry = await lstat(path)
  if (!entry.isDirectory() || (process.getuid && entry.uid !== process.getuid()) || (entry.mode & 0o077) !== 0) {
    throw new AgentMuxError('The separate identity directory cannot be verified.', 'MESH_IDENTITY_DIRECTORY_UNCONFIRMED')
  }
}

/** One existing Host namespace for the separate Mesh identity. The App and its original Host stay bound. */
export function localMeshIdentity(originalUserData: string, installed = false) {
  let preparing: Promise<MeshOwner> | undefined
  let prepared: { socketPath: string; runtimeId: string | null; configuration: ReturnType<typeof desktopHostConfiguration> } | undefined
  function configuration(scope: Awaited<ReturnType<typeof localMeshIdentityNamespace>>, runtimeId: string | null, retry = false) {
    if (!prepared || prepared.socketPath !== scope.socketPath || prepared.runtimeId !== runtimeId ||
      (retry && prepared.configuration.installedHost?.issue !== undefined)) {
      prepared = { socketPath: scope.socketPath, runtimeId, configuration: desktopHostConfiguration(
        workbenchProfile(scope.profile).configuration, join(scope.profile, 'connectors'), installed, scope.environment
      ) }
    }
    return prepared.configuration
  }

  async function start(expectedRuntimeId?: string) {
    const scope = await localMeshIdentityNamespace(originalUserData)
    const source = { storePath: scope.storePath, stateDirectory: dirname(scope.storePath) }
    const inspectIdentity = () => inspectInstalledRuntimeAddress(source, scope.environment)
    const previous = await inspectIdentity()
    if (expectedRuntimeId && expectedRuntimeId !== previous) throw new AgentMuxError(
      'This Mac could not verify the previously selected Mesh identity. Restore that identity or use the original identity.', 'RUNTIME_OWNER_MISMATCH')
    for (const path of [scope.profile, scope.runtime, scope.state]) await ensurePrivateDirectory(path)
    await ensureDesktopHost(scope.storePath, scope.socketPath, configuration(scope, previous, true), previous ?? undefined)

    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: scope.socketPath } })
    const signal = AbortSignal.timeout(10_000)
    try {
      const durable = await inspectIdentity()
      const { owner } = await rpc.call('runtime.owner.identity', {}, { signal })
      if (!durable || owner.runtimeId !== durable || (previous && previous !== durable) || owner.availability !== 'connected') {
        throw new AgentMuxError('The separate Host has not confirmed its saved Runtime identity. Check this identity again.', 'RUNTIME_OWNER_MISMATCH')
      }
      const runtimeFence = { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }
      for (;;) {
        const settings = await rpc.call('settings.mesh.inspect', {}, { runtimeFence, signal })
        if (settings.identity) return parseMeshNetworkResult('settings.mesh.inspect', settings, {}, runtimeFence).owner
        const mesh = await rpc.call('mesh.inspect', {}, { runtimeFence, signal })
        if (mesh.apply.issue?.code === 'MESH_IDENTITY_UNCONFIRMED') throw new AgentMuxError(
          'The separate Host’s original Mesh identity needs recovery. Its saved data is retained.', mesh.apply.issue.code)
        await wait(150, undefined, { signal })
      }
    } finally { await rpc.dispose() }
  }

  return {
    /** Application startup maintenance is limited to a saved, already serving namespace. */
    async maintainSelected(runtimeId: string) {
      if (!installed) return
      const scope = await localMeshIdentityNamespace(originalUserData)
      await checkInstalledDesktopHost(scope.storePath, scope.socketPath, configuration(scope, runtimeId), runtimeId)
    },
    async prepare(expectedRuntimeId?: string): Promise<MeshOwner> {
      preparing ??= start(expectedRuntimeId).finally(() => { preparing = undefined })
      const owner = await preparing
      if (expectedRuntimeId && owner.runtimeId !== expectedRuntimeId) throw new AgentMuxError(
        'The original selected Mesh identity has changed. Check its saved identity again.', 'RUNTIME_OWNER_MISMATCH')
      return owner
    },
    async call<M extends MeshNetworkMethod>(runtimeId: string, method: M, params: MeshNetworkParams[M], context: { signal: AbortSignal; runtimeFence?: MeshOwner }) {
      const scope = await localMeshIdentityNamespace(originalUserData)
      const { signal } = context
      let runtimeFence = context.runtimeFence
      const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: scope.socketPath } })
      try {
        if (!runtimeFence) {
          const { owner } = await rpc.call('runtime.owner.identity', {}, { signal })
          if (owner.runtimeId !== runtimeId || owner.availability !== 'connected') throw new AgentMuxError(
            'The selected Mesh identity is unconfirmed. Check this identity again.', 'RUNTIME_OWNER_MISMATCH')
          runtimeFence = { runtimeId, ownerInstanceId: owner.ownerInstanceId }
        }
        return parseMeshNetworkResult(method, await rpc.call(method, params as AgentMuxRpcParams<M>, { signal, runtimeFence }), params, runtimeFence)
      } finally { await rpc.dispose() }
    },
    async node<M extends NodeOwnerMethod>(runtimeId: string, method: M, params: AgentMuxRpcParams<M>, { signal }: { signal: AbortSignal }) {
      if ('target' in params) throw new AgentMuxError('The Node request already has a target.', 'INVALID_CONTROL_REQUEST')
      const scope = await localMeshIdentityNamespace(originalUserData)
      const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: scope.socketPath } })
      try {
        const { owner } = await rpc.call('runtime.owner.identity', { expectedRuntimeId: runtimeId }, { signal })
        if (owner.runtimeId !== runtimeId || owner.availability !== 'connected') {
          throw new AgentMuxError('The selected Mesh identity is unconfirmed. Check this identity again.', 'RUNTIME_OWNER_MISMATCH')
        }
        return await rpc.call(method, params, { signal, runtimeFence: { runtimeId, ownerInstanceId: owner.ownerInstanceId } })
      } finally { await rpc.dispose() }
    }
  }
}
