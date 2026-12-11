import type { TopicKnowledge, TopicKnowledgeResource, TopicKnowledgeSource, TopicKnowledgeWrite } from '@agentmux/core/control'

export type KnowledgeCapture = Pick<TopicKnowledgeResource, 'hostId' | 'workspaceId' | 'workspacePath'> & {
  sources: TopicKnowledgeSource[]
  noteIds?: string[]
}
export type KnowledgeEditTarget = {
  topicId: string
  expectedResource: TopicKnowledgeResource | null
  topicLabel?: string
  entry?: TopicKnowledge
  title?: string
  sources?: TopicKnowledgeSource[]
  capture?: KnowledgeCapture
  creation?: { title: string; spaceId?: string; categoryId?: string; stage: 'planned' | 'checking' | 'created' }
}
export type KnowledgeFields = Pick<TopicKnowledge, 'title' | 'content' | 'form' | 'certainty'> & { scope: string }
export type BoundKnowledgeWrite = TopicKnowledgeWrite & { expectedResource: TopicKnowledgeResource }
export type KnowledgeDraft = {
  target: KnowledgeEditTarget
  entryId: string
  fields: KnowledgeFields
  submission?: BoundKnowledgeWrite | null
  confirmed?: TopicKnowledge
}
export type SavedKnowledgeDraft = { revision: string; draft: KnowledgeDraft }

/** One unfinished collection per original selection. Live browser URLs can change while the research stays put. */
export function knowledgeCaptureKey({ hostId, workspaceId, workspacePath, sources }: KnowledgeCapture): string {
  const anchor = sources[0]?.kind === 'survey' ? sources.slice(0, 1) : sources
  return JSON.stringify(['collect', hostId, workspaceId, workspacePath, anchor.map(source => Object.entries(source).sort())])
}

export function knowledgeDraftKey(target: KnowledgeEditTarget): string {
  if (target.capture) return knowledgeCaptureKey(target.capture)
  const r = target.expectedResource
  return JSON.stringify(['knowledge', r?.hostId, r?.workspaceId, r?.workspacePath, r?.zoneId, r?.zonePath,
    target.topicId, target.entry?.entryId ?? null, target.sources ?? []])
}

/** Preserve even unfinished, temporarily invalid form values. Never give another entry's request to a recovered editor. */
export function readKnowledgeDraft(value: unknown, key: string): SavedKnowledgeDraft {
  const saved = value as SavedKnowledgeDraft | null
  const draft = saved?.draft, target = draft?.target, fields = draft?.fields
  const request = draft?.submission
  if (!saved || !draft || !target || !fields || typeof saved.revision !== 'string' || !saved.revision ||
    typeof draft.entryId !== 'string' || !draft.entryId || typeof target.topicId !== 'string' || !target.topicId ||
    typeof fields.title !== 'string' || typeof fields.scope !== 'string' || typeof fields.content !== 'string' ||
    !['reference', 'derived'].includes(fields.form) || !['proposal', 'inference', 'fact', 'decision'].includes(fields.certainty) ||
    knowledgeDraftKey(target) !== key ||
    [target.entry, draft.confirmed, request].some(item => item && (item.topicId !== target.topicId || item.entryId !== draft.entryId)) ||
    request && (JSON.stringify(request.expectedResource) !== JSON.stringify(target.expectedResource) ||
      request.expectedRevision !== ((draft.confirmed ?? target.entry)?.revision ?? null))) {
    throw new Error('The original knowledge draft could not be verified. Its saved content is retained.')
  }
  return saved
}
