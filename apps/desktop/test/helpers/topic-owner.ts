import { join } from 'node:path'
import { vi } from 'vitest'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import type { ScratchTopics } from '@agentmux/host/mote-resources'
import { OrdinaryWorkspaceFiles } from '@agentmux/host/ordinary-files'
import { TopicKnowledgeOwner } from '@agentmux/host/topic-knowledge'
import { TopicSpatialOwner } from '@agentmux/host/topic-spatial-owner'
import type { WorkspaceRecord } from '../../src/shared/contracts'
import { api } from '../../src/renderer/src/lib/api'
import { desktopBindingsFromSpatial } from '../../src/renderer/src/lib/desktop-spatial-state'
import { useAppStore } from '../../src/renderer/src/store'

export function connectTopicOwner(root: string, workspace: WorkspaceRecord, owner: ScratchTopics) {
  const state = new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  const files = new OrdinaryWorkspaceFiles()
  const content = new TopicKnowledgeOwner(owner, files, () => workspace)
  content.setSpatialPort(new TopicSpatialOwner({
    state, workspace: () => workspace,
    topics: () => content.listTopicSnapshots(), categories: () => content.listCategories(),
    ensureDefaultCategory: () => content.ensureDefaultCategoryContent()
  }))
  const create = vi.spyOn(api.topics, 'call').mockImplementation((method, params) => content.call(method, params))
  useAppStore.setState({ refreshSpatialState: async () => {
    const saved = await state.read()
    if (!saved) throw new Error('Missing the committed Topic graph')
    useAppStore.setState({ spaceZoneBindings: desktopBindingsFromSpatial(saved.graph) })
  } })
  return { content, create, files }
}
