import type { AgentMuxSpatialStateStore } from '../../../../packages/core/src/spatial-state'

/** Independent writer shared by the filesystem worker and the in-process Core consumer. */
export async function editTabLabel(owner: AgentMuxSpatialStateStore, id: string, value: string): ReturnType<AgentMuxSpatialStateStore['mutateDisplayLabel']> {
  const target = { kind: 'tab', id }
  const { label } = await owner.readDisplayLabel(target)
  return owner.mutateDisplayLabel({
    operationId: 'external-edit-' + id, target, value, expectedNameRevision: label?.nameRevision ?? 0, source: 'manual'
  }, {
    actor: { kind: 'user', id: 'fixture-user', verified: true }, source: 'cli',
    entryPoint: 'tab-label', transport: 'unix', location: { tabId: id }
  })
}
