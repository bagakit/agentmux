import { AgentMuxError, type AgentMuxSpatialGraph } from '@agentmux/core'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import type { FileWorkspace } from './file-resource.js'
import { directoryIdentity, homeZoneId } from './mote-model.js'
import { SCRATCH_WORKSPACE_ID, type ScratchDirectoryFact } from './mote-topic-model.js'

const unconfirmed = () =>
  new AgentMuxError(
    'The exact original Mote target is unconfirmed. Its original files, conversations and robot remain available. Refresh that Mote before starting this request.',
    'MOTE_CONNECTION_SOURCE_UNCONFIRMED'
  )
/** Qualifies the original Mote/home/workspace identity without reading its appearance or public copy. */
export class MoteConnectionTargetOwner<W extends FileWorkspace = FileWorkspace> {
  constructor(
    private readonly ports: {
      topology(): Promise<Pick<AgentMuxSpatialGraph, 'spaces' | 'zones' | 'bindings'> | null>
      workspace(id: string): W | undefined | Promise<W | undefined>
      topicForDirectory(workspace: W, directory: string): Promise<ScratchDirectoryFact | null>
    }
  ) {}
  async assertTarget(target: MotePreferencesTarget): Promise<void> {
    await this.readTarget(target)
  }

  async readTarget(target: MotePreferencesTarget): Promise<{ moteId: string; directoryPaths: string[] }> {
    try {
      const topology = await this.ports.topology()
      const spaces = topology?.spaces.filter((s) => s.spaceId === target.spaceId),
        zones = topology?.zones.filter((z) => z.zoneId === target.zoneId)
      const mote = spaces?.length === 1 ? spaces[0] : null,
        zone = zones?.length === 1 ? zones[0] : null
      const workspace = await this.ports.workspace(target.expectedResource.workspaceId)
      if (
        !mote ||
        mote.kind !== 'mote' ||
        !zone ||
        zone.kind !== 'home' ||
        zone.zoneId !== homeZoneId(mote.spaceId) ||
        !workspace ||
        workspace.id !== SCRATCH_WORKSPACE_ID ||
        workspace.hostId !== target.expectedResource.hostId ||
        workspace.path !== target.expectedResource.workspacePath ||
        mote.hostId !== workspace.hostId ||
        zone.hostId !== workspace.hostId ||
        zone.workspaceId !== workspace.id ||
        !mote.directoryPath ||
        !topology?.bindings.some((b) => b.spaceId === mote.spaceId && b.zoneId === zone.zoneId)
      )
        throw unconfirmed()
      const fact = await this.ports.topicForDirectory(workspace, mote.directoryPath)
      if (
        !fact ||
        fact.id !== mote.topicId ||
        !fact.confirmedDirectoryPaths?.includes(mote.directoryPath) ||
        (!fact.identityDirectoryPath || directoryIdentity(workspace.hostId, fact.identityDirectoryPath)) !== mote.spaceId ||
        !zone.directoryPath ||
        !fact.confirmedDirectoryPaths?.includes(zone.directoryPath)
      )
        throw unconfirmed()
      return { moteId: fact.id, directoryPaths: [...fact.confirmedDirectoryPaths] }
    } catch { throw unconfirmed() }
  }
}
