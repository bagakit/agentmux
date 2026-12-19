import { parseComposerDraft, selectedImageReference } from '@agentmux/client-ui/composer-semantic-reference'
import { splitPastedImageReferences } from '@agentmux/client-ui/pasted-image-reference'
import type { AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import type { AgentSteerQueueEntry } from '../store'
import { desktopAgentPresentationFromSpatial } from './desktop-agent-presentation'

export type LocalInputTarget = { hostId: string; agentSessionId: string }
export type LocalRetainedInput = {
  kind: 'draft' | 'queue' | 'project'
  key: string
  target?: LocalInputTarget | undefined
  text: string
  entry?: AgentSteerQueueEntry
}

function exactTarget(candidates: readonly (LocalInputTarget | undefined)[]): LocalInputTarget | undefined {
  const known = candidates.filter((value): value is LocalInputTarget => Boolean(value?.hostId && value.agentSessionId))
  const first = known[0]
  return first && known.every(value => value.hostId === first.hostId && value.agentSessionId === first.agentSessionId) ? first : undefined
}

export function spatialDraftKeys(graph: AgentMuxSpatialGraph, region: AgentMuxSpatialGraph['regions'][number]) {
  const presentation = graph.resources && desktopAgentPresentationFromSpatial(graph, region)
  const owner = region.kind === 'agent' ? presentation?.sessionId ?? region.agentSessionId : null
  return owner && owner !== region.regionId ? [region.regionId, owner] : [region.regionId]
}

/** A reading projection of existing client owners. Missing bindings retain the original key. */
export function localRetainedInputs(drafts: Readonly<Record<string, string>>, queues: Readonly<Record<string, readonly AgentSteerQueueEntry[]>>,
  graph: AgentMuxSpatialGraph | null): LocalRetainedInput[] {
  const owners = new Map<string, LocalInputTarget[]>()
  if (graph) for (const region of graph.regions) if (region.kind === 'agent' && region.agentSessionId && region.execution) {
    for (const key of spatialDraftKeys(graph, region)) {
      if (!Object.hasOwn(drafts, key)) continue
      const targets = owners.get(key) ?? []
      targets.push({ hostId: region.execution.hostId, agentSessionId: region.agentSessionId })
      owners.set(key, targets)
    }
  }
  const inputs: LocalRetainedInput[] = []
  for (const [key, text] of Object.entries(drafts)) if (text) inputs.push({ kind: 'draft', key, text,
    target: exactTarget(owners.get(key) ?? []) })
  for (const [key, queue] of Object.entries(queues)) for (const entry of queue) inputs.push({ kind: 'queue', key,
    text: entry.text, entry, target: exactTarget([entry.directInputControl, entry.resumeInputIntent?.control, entry.browserRecipient]) })
  return inputs
}

export function localInputPresentation(text: string, { search = false } = {}) {
  const prose: string[] = [], attachments = new Set<string>()
  const collectText = (value: string) => {
    for (const segment of splitPastedImageReferences(value)) {
      if (segment.kind === 'text') prose.push(segment.text)
      else attachments.add(segment.path.split(/[\\/]/).at(-1) ?? segment.path)
    }
  }
  for (const part of parseComposerDraft(text)) {
    if ('text' in part) collectText(part.text)
    else {
      const image = selectedImageReference(part.reference)
      attachments.add(image?.upload.name ?? part.reference.label)
    }
  }
  const normalized = prose.join(' ').replace(/\s+/gu, ' ').trim()
  const excerpt = normalized.length > 220 ? normalized.slice(0, 220) + '…' : normalized
  return {
    excerpt: excerpt || (attachments.size ? [...attachments].join(' · ') : 'Saved input'),
    attachments: normalized ? [...attachments] : [],
    hasResources: attachments.size > 0,
    searchText: search ? [text, ...(normalized === text ? [] : [normalized]), ...attachments].join('\n').toLocaleLowerCase() : '',
  }
}
