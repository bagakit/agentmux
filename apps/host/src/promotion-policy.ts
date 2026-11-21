import { AgentMuxError } from '@agentmux/core'
import { readOriginalMoteConfiguration, type ScratchTopics } from './mote-resources.js'
import { PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID } from './mote-topic-model.js'
import type { AgentMuxSpaceAddress } from '@agentmux/core/control'
import type { AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'

type MoteAdmissionTarget = { topicId: string; spaceId: string }

/** The original Zone resource can confirm the Mote even when its display facts are unavailable. */
export function promotionMoteTarget(graph: AgentMuxSpatialGraph, { spaceId, zoneId }: Pick<AgentMuxSpaceAddress, 'spaceId' | 'zoneId'>): MoteAdmissionTarget | undefined {
  const owner = zoneId ? graph.resources['zone:' + zoneId] : undefined
  if (owner && typeof owner === 'object' && !Array.isArray(owner) && owner.contentKind === 'mote' &&
    owner.workspaceId === SCRATCH_WORKSPACE_ID && typeof owner.topicId === 'string' && typeof owner.spaceId === 'string') {
    return { topicId: owner.topicId, spaceId: owner.spaceId }
  }
  const bound = new Set(zoneId ? graph.bindings.filter(binding => binding.zoneId === zoneId).map(binding => binding.spaceId) : spaceId ? [spaceId] : [])
  const candidates = graph.spaces.filter(space => bound.has(space.spaceId) && space.kind === 'mote' && space.topicId !== undefined)
  const target = candidates.find(space => space.spaceId === spaceId) ?? (candidates.length === 1 ? candidates[0] : undefined)
  return target?.topicId ? { topicId: target.topicId, spaceId: target.spaceId } : undefined
}

/** Read the original configuration for a new admission only. Existing operations retain their recovery. */
export async function assertPromotionEnabled(configurationPath: string): Promise<void> {
  let config: unknown
  try { config = await readOriginalMoteConfiguration(configurationPath) }
  catch { throw new AgentMuxError('The original Promotion settings are unreadable. Existing Agents and operations remain available.', 'PROMOTION_POLICY_UNCONFIRMED') }
  if (!config || typeof config !== 'object' || Array.isArray(config))
    throw new AgentMuxError('Promotion settings are unconfirmed. Existing Agents and promotion operations remain available.', 'PROMOTION_POLICY_UNCONFIRMED')
  const promotion = (config as { promotion?: unknown }).promotion
  if (promotion === undefined) return
  if (!promotion || typeof promotion !== 'object' || Array.isArray(promotion) || typeof (promotion as { enabled?: unknown }).enabled !== 'boolean')
    throw new AgentMuxError('The saved Promotion switch is unconfirmed. Inspect Promotion settings; original work and operations are retained.', 'PROMOTION_POLICY_UNCONFIRMED')
  // User-authored scope: refuse only a new promotion, never a healthy Agent or an existing operation.
  if (!(promotion as { enabled: boolean }).enabled)
    throw new AgentMuxError('New promotions are disabled. Enable Allow promotion in Settings → Promotion. Existing Motes and unfinished promotions remain available.', 'PROMOTION_DISABLED')
}

/** The Source Mote owns archive ordering even when a different Core will execute the Agent. */
export async function admitPromotionToMote<T>(configurationPath: string, topics: ScratchTopics, mote: MoteAdmissionTarget,
  admitted: () => Promise<boolean>, commit: () => Promise<T>, observeIssue: (issue: string) => void, signal?: AbortSignal): Promise<T> {
  if (mote.topicId === PMO_TEAMS_TOPIC_ID) return await commit()
  const config = await readOriginalMoteConfiguration(configurationPath) as { workspaces?: Array<{ id: string; hostId: string; path: string }> } | null
  const matches = Array.isArray(config?.workspaces) ? config.workspaces.filter(workspace =>
    workspace?.id === SCRATCH_WORKSPACE_ID && workspace.hostId === 'local' && typeof workspace.path === 'string') : []
  if (matches.length !== 1) throw new AgentMuxError('The original Mote archive owner is unconfirmed. Refresh the destination; existing work is retained.', 'MOTE_ARCHIVE_ORDER_UNCONFIRMED')
  return await topics.withMoteArchiveForAdmission(matches[0]!, mote.topicId, mote.spaceId, async archive => {
    if (archive.state === 'archived' && !await admitted()) throw new AgentMuxError(
      'The selected Mote was archived. Choose another Mote or restore it from the Mote directory.', 'MOTE_ARCHIVED')
    if (archive.state === 'unknown') observeIssue(archive.issue)
    return await commit()
  }, signal)
}
