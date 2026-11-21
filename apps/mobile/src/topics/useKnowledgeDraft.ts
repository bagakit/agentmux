import { useEffect, useRef, useState } from 'react'
import { useMobileWebUpdateSafetyOwner } from '../mobile-web/update-safety'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import { parseTopicResult, sameTopicKnowledgeResource, type TopicKnowledge, type TopicKnowledgeResource } from '@agentmux/core/control'
import { randomClientRequestId } from '@agentmux/core/relay-hosted'
import { getDeviceWorkface, DeviceWorkfaceRecordChangedError, type DeviceWorkfaceStore } from '../recovery/device-workface'
import { freezeMobileKnowledgeInput, knowledgeDraftIdentity, mobileKnowledgeDraftKey, parseMobileKnowledgeDraft,
  parseMobileKnowledgeDraftKey, parseMobileKnowledgeDraftScope, sameMobileKnowledgeDraftScope,
  type MobileKnowledgeDraft, type MobileKnowledgeDraftScope,
  type MobileKnowledgeAttempt } from '../recovery/knowledge-drafts'

type EditableDraft = Omit<MobileKnowledgeDraft, 'scope'> & { scope: MobileKnowledgeDraftScope | null }
export type MobileKnowledgeEditTarget = { topicId: string; entryId: string; entry?: TopicKnowledge;
  scope?: MobileKnowledgeDraftScope | null; draftKey?: string; isNew?: boolean; expectedResource?: TopicKnowledgeResource }
export type KnowledgeSourceChoice = { topicId: string; title: string; resource: TopicKnowledgeResource; scope: MobileKnowledgeDraftScope; ownerInstanceId: string }
const sameResource = (a?: TopicKnowledgeResource, b?: TopicKnowledgeResource) =>
  a && b ? sameTopicKnowledgeResource(a, b) : !a && !b
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const authored = (draft: EditableDraft) => ({ title: draft.title.trim(), content: draft.content, form: draft.form,
  certainty: draft.certainty, sources: draft.sources, ...(draft.authoringScope.trim() ? { scope: draft.authoringScope.trim() } : {}) })

/** Read the original client identity, never infer a Host from the RPC function. */
export function mobileKnowledgeDraftSource(client: AgentMuxHostedClient | null, owner: DeviceWorkfaceStore):
  { scope: MobileKnowledgeDraftScope; ownerInstanceId: string } | null {
  try {
    const runtime = client?.runtimeOwnerIdentity(), { host } = owner.snapshotIdentity()
    if (!runtime || runtime.availability !== 'connected' || !runtime.ownerInstanceId) return null
    return { scope: parseMobileKnowledgeDraftScope({ origin: host?.origin || owner.snapshotNavigation().workface.hostUrl || location.origin,
      runtimeId: runtime.runtimeId, deviceHostId: host?.hostId ?? null }), ownerInstanceId: runtime.ownerInstanceId }
  } catch { return null }
}
function restore(draft: MobileKnowledgeDraft): MobileKnowledgeDraft {
  return { ...draft, attempts: draft.attempts.map(attempt => attempt.phase === 'sending'
    ? { ...attempt, phase: 'unknown', issue: attempt.issue ?? '上次保存还没确认。' } : attempt) }
}

/** One scoped device draft. Public reads never settle its unknown attempts. */
export function useKnowledgeDraft(target: MobileKnowledgeEditTarget, client: AgentMuxHostedClient | null,
  connected: boolean, onSaved: (entry: TopicKnowledge, keepEditing: boolean) => void) {
  const initial = useRef<{ owner: DeviceWorkfaceStore; recordId: string | null; saved: MobileKnowledgeDraft | null;
    draft: EditableDraft; choices: MobileKnowledgeDraft[] } | null>(null)
  if (!initial.current) {
    const owner = getDeviceWorkface(), record = owner.snapshot().record, source = mobileKnowledgeDraftSource(client, owner)
    const choices = (record.knowledgeDrafts ?? []).filter(value => value.topicId === target.topicId && value.entryId === target.entryId)
    let exactKey: string | null = null
    if (target.draftKey) {
      try {
        const key = parseMobileKnowledgeDraftKey(target.draftKey)
        if (key.topicId === target.topicId && key.entryId === target.entryId
          && (!target.expectedResource || sameResource(key.expectedResource, target.expectedResource))) exactKey = target.draftKey
      } catch { /* A malformed reference cannot choose another stored draft. */ }
    } else if (source) exactKey = mobileKnowledgeDraftKey(target.topicId, target.entryId, target.scope ?? source.scope, target.expectedResource)
    const saved = choices.find(value => knowledgeDraftIdentity(value) === exactKey) ?? null
    const entry = target.entry
    const scope = saved?.scope ?? (target.scope === undefined ? source?.scope ?? null : target.scope)
    initial.current = { owner, recordId: owner.recordIdentity(), saved, choices,
      draft: saved ? restore(saved) : { topicId: target.topicId, entryId: target.entryId, scope,
        ...(target.expectedResource && !target.draftKey ? { expectedResource: { ...target.expectedResource } } : {}),
        ...(!entry && !target.isNew ? { baselinePending: true as const } : {}),
        title: entry?.title ?? '', content: entry?.content ?? '', form: entry?.form ?? 'derived', certainty: entry?.certainty ?? 'proposal',
        sources: structuredClone(entry?.sources ?? []), authoringScope: entry?.scope ?? '', expectedRevision: entry?.revision ?? null,
        attempts: [], blockedAttemptId: null } }
  }
  const { owner, recordId } = initial.current
  const [draft, setDraft] = useState<EditableDraft>(initial.current.draft), current = useRef(draft)
  const [draftKey, setDraftKey] = useState(() => initial.current!.saved ? knowledgeDraftIdentity(initial.current!.saved) : null)
  const durable = useRef(initial.current.saved), queue = useRef<Promise<unknown>>(Promise.resolve())
  const [storageIssue, setStorageIssue] = useState(''), [notice, setNotice] = useState(''), [saving, setSaving] = useState(false)
  const [adopting, setAdopting] = useState(false)
  const [checked, setChecked] = useState<{ entry: TopicKnowledge | null; scope: MobileKnowledgeDraftScope; ownerInstanceId: string; resource: TopicKnowledgeResource } | null>(null)
  const [localCopies, setLocalCopies] = useState<EditableDraft[]>([])
  const conflict = useRef<{ canonical: MobileKnowledgeDraft | null } | null>(null)
  const flight = useRef(false), preparingAdoption = useRef(false), mounted = useRef(true)
  const reloadDirty = useRef(false), reloadRevision = useRef(0)
  const unbackedCopies = useRef(new Set<EditableDraft>())
  useMobileWebUpdateSafetyOwner(() => unbackedCopies.current.size ? '本页保留了知识冲突副本；请先复制保全，再更新网页。'
    : reloadDirty.current || flight.current ? '知识草稿或保存操作尚未确认；请保存或复制保全后再更新网页。' : null)
  const newIntentRetained = useRef(initial.current.saved !== null || target.isNew !== true)
  const edited = useRef(false)
  function retainedDraft() {
    return durable.current || reloadDirty.current || unbackedCopies.current.size || flight.current || target.isNew
      ? { title: current.current.title } : null
  }
  async function canReplace() {
    await queue.current.catch(() => {})
    return !reloadDirty.current && !unbackedCopies.current.size && !flight.current
  }
  const context = useRef({ client, epoch: 0 }); if (context.current.client !== client) context.current = { client, epoch: context.current.epoch + 1 }
  const latest = useRef({ connected, onSaved }); latest.current = { connected, onSaved }
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; context.current.epoch += 1 } }, [])
  const display = (next: EditableDraft) => { current.current = next; if (mounted.current) setDraft(next) }
  const confirmedSource = mobileKnowledgeDraftSource(client, owner)
  const sourceIssue = draft.scope && (confirmedSource && !sameMobileKnowledgeDraftScope(draft.scope, confirmedSource.scope)
    || draft.expectedResource && target.expectedResource && !sameTopicKnowledgeResource(draft.expectedResource, target.expectedResource))
    ? '本页草稿的原 Mac 或 Topic 与当前来源不同。正文仍可编辑和复制。' : ''
  useEffect(() => {
    const entry = target.entry, source = mobileKnowledgeDraftSource(client, owner), old = current.current
    if (!entry || entry.topicId !== old.topicId || entry.entryId !== old.entryId || !old.expectedResource || !target.expectedResource
      || !sameTopicKnowledgeResource(old.expectedResource, target.expectedResource) || !source || !target.scope
      || !sameMobileKnowledgeDraftScope(source.scope, target.scope) || owner.recordIdentity() !== recordId) return
    // A late original read can initialize an untouched empty editor, never
    // overwrite an existing durable draft or input typed while it was pending.
    if (old.baselinePending && !edited.current && durable.current === null && old.attempts.length === 0) {
      const { baselinePending: _pending, ...ready } = old
      display({ ...ready, scope: target.scope, title: entry.title, content: entry.content, form: entry.form,
        certainty: entry.certainty, sources: structuredClone(entry.sources), authoringScope: entry.scope ?? '', expectedRevision: entry.revision })
    } else if (old.baselinePending) setChecked({ entry, resource: old.expectedResource, ...source })
  }, [target.entry, target.scope, target.expectedResource, client, owner, recordId])

  function retain(next: EditableDraft, originalOwner?: () => boolean, publish = true): Promise<{ committed: boolean }> {
    reloadDirty.current = true
    const revision = ++reloadRevision.current
    if (publish) display(next)
    const work = queue.current.catch(() => {}).then(async () => {
      if (originalOwner && !originalOwner()) {
        if (mounted.current) setStorageIssue('Mac 连接或设备记录已变化，新知识的正文还没备份。')
        return { committed: false }
      }
      if (!next.scope) {
        if (mounted.current) setStorageIssue('还没确认当前连接的 Mac，正文还没备份；请连回原来的 Mac，或选择已存的草稿。')
        return { committed: false }
      }
      if (conflict.current) return { committed: false }
      try {
        const captured = parseMobileKnowledgeDraft(next)
        const acknowledgement = await owner.editKnowledgeDraft(durable.current, captured, recordId)
        if (acknowledgement.recordId !== recordId || owner.recordIdentity() !== recordId) throw new DeviceWorkfaceRecordChangedError('设备记录已更换，本页正文没有写入新记录。')
        if (!acknowledgement.applied) {
          conflict.current = { canonical: acknowledgement.draft }
          if (mounted.current) setStorageIssue('另一个页面已保存这份草稿，这次未发送；请先复制正文，或选择要保留的版本。')
          return { committed: false }
        }
        durable.current = acknowledgement.draft
        if (mounted.current) {
          setDraftKey(knowledgeDraftIdentity(captured))
          setStorageIssue('')
        }
        return { committed: true }
      } catch (error) {
        if (mounted.current) setStorageIssue(`${message(error)} 备份里可能没有这次输入，请先复制正文。`)
        return { committed: false }
      }
    })
    queue.current = work
    void work.then(result => { if (revision === reloadRevision.current && result.committed) reloadDirty.current = false })
    return work
  }
  useEffect(() => {
    if (newIntentRetained.current) return
    const old = current.current, originalClient = context.current.client, epoch = context.current.epoch
    const source = mobileKnowledgeDraftSource(originalClient, owner)
    if (!connected || !source || !old.scope || !sameMobileKnowledgeDraftScope(old.scope, source.scope)
      || owner.recordIdentity() !== recordId) {
      setStorageIssue('还没确认当前连接的 Mac，新知识的正文还没备份。')
      return
    }
    // The user's explicit New action minted this ID. Retain even an empty
    // draft, without creating a Host entry or treating a read as a write ACK.
    newIntentRetained.current = true
    setStorageIssue('正在把新知识存到这台手机…')
    void retain(old, () => {
      const now = mobileKnowledgeDraftSource(context.current.client, owner)
      return mounted.current && context.current.client === originalClient && context.current.epoch === epoch
        && latest.current.connected && owner.recordIdentity() === recordId && !!now
        && now.ownerInstanceId === source.ownerInstanceId && sameMobileKnowledgeDraftScope(now.scope, old.scope!)
    })
  }, [client, connected, owner, recordId])
  function edit(field: 'title' | 'content' | 'form' | 'certainty' | 'authoringScope', value: string) {
    edited.current = true
    const next = { ...current.current, [field]: value } as EditableDraft
    if (preparingAdoption.current) {
      reloadDirty.current = true
      reloadRevision.current += 1
      display(next)
    } else void retain(next)
  }
  function keepDeviceConflict() {
    if (!conflict.current) return
    if (owner.recordIdentity() !== recordId) { setStorageIssue('设备记录已更换，本页正文没有写入新记录；请先复制正文。'); return }
    const old = current.current, canonical = conflict.current.canonical, attempts = [...(canonical?.attempts ?? [])]
    for (const attempt of old.attempts) {
      const existing = attempts.find(value => value.attemptId === attempt.attemptId)
      if (existing && (!same(existing.input, attempt.input) || existing.ownerInstanceId !== attempt.ownerInstanceId)) {
        setStorageIssue('同一次保存出现了两份不同的请求，已都保留；请核对后再保存。'); return
      }
      if (!existing) attempts.push(attempt)
    }
    durable.current = canonical; conflict.current = null
    void retain({ ...old, attempts, blockedAttemptId: old.blockedAttemptId ?? canonical?.blockedAttemptId ?? null })
  }
  function chooseStored(value: MobileKnowledgeDraft) {
    if (flight.current || owner.recordIdentity() !== recordId) return
    // This explicit choice never guesses a Runtime. Keep the unsaved local
    // version available for copying before adopting the selected stored key.
    const prior = current.current
    if (reloadDirty.current) unbackedCopies.current.add(prior)
    setLocalCopies(values => [...values, prior])
    reloadDirty.current = false; reloadRevision.current += 1
    durable.current = value; conflict.current = null; setChecked(null); setStorageIssue(''); setNotice('已采用这份草稿。')
    setDraftKey(knowledgeDraftIdentity(value))
    display(restore(value))
  }
  function canChooseSource(choice: KnowledgeSourceChoice) {
    const old = current.current, location = old.topicLocation
    return !old.expectedResource && old.topicId === choice.topicId
      && (!location || location.hostId === choice.resource.hostId && location.zoneId === choice.resource.zoneId)
  }
  function confirmCopy(copy: EditableDraft) {
    unbackedCopies.current.delete(copy)
    setNotice('已复制这份本页副本。')
  }
  async function chooseSource(choice: KnowledgeSourceChoice) {
    if (flight.current) return
    const old = current.current, epoch = context.current.epoch
    const valid = () => {
      const source = mobileKnowledgeDraftSource(context.current.client, owner)
      return mounted.current && latest.current.connected && owner.recordIdentity() === recordId && epoch === context.current.epoch
        && !!source && source.ownerInstanceId === choice.ownerInstanceId && sameMobileKnowledgeDraftScope(source.scope, choice.scope)
        && (!old.scope || sameMobileKnowledgeDraftScope(old.scope, choice.scope))
    }
    if (!canChooseSource(choice) || !valid()) {
      setNotice('还没确认这份草稿的原来源，正文和原请求保留。'); return
    }
    await queue.current.catch(() => {})
    if (current.current !== old || conflict.current || !valid()) return
    // Keep the unbound snapshot under its original key, including any earlier
    // unknown request. Selecting a source neither changes that request nor reads an entry.
    if (reloadDirty.current) unbackedCopies.current.add(old)
    setLocalCopies(values => [...values, old])
    durable.current = null
    setChecked(null)
    setNotice(target.isNew ? '已选定原 Topic，可以继续编辑。' : '')
    await retain({ ...old, scope: choice.scope, expectedResource: { ...choice.resource }, sourceTitle: choice.title,
      ...(!target.isNew ? { baselinePending: true } : {}) }, valid)
  }
  async function inspect() {
    const old = current.current, originalClient = context.current.client, source = mobileKnowledgeDraftSource(originalClient, owner), epoch = context.current.epoch
    if (!old.expectedResource) { setNotice('请先选择具名原来源，正文和原请求保留。'); return }
    if (!originalClient?.forwardRpc || !latest.current.connected || !old.scope || !source || !sameMobileKnowledgeDraftScope(old.scope, source.scope)
      || owner.recordIdentity() !== recordId) { setNotice('没能核对：当前连接的 Mac 与这条知识不一致。'); return }
    const valid = () => {
      const now = mobileKnowledgeDraftSource(context.current.client, owner)
      return mounted.current && context.current.client === originalClient && context.current.epoch === epoch && latest.current.connected
        && owner.recordIdentity() === recordId && !!now && now.ownerInstanceId === source.ownerInstanceId
        && sameMobileKnowledgeDraftScope(now.scope, old.scope!)
    }
    try {
      const input = { topicId: old.topicId, entryId: old.entryId, expectedResource: old.expectedResource }
      const result = parseTopicResult('topic.knowledge.read', await originalClient.forwardRpc('topic.knowledge.read', input, undefined, {
        runtimeId: source.scope.runtimeId, ownerInstanceId: source.ownerInstanceId
      }), input)
      if (valid()) { setChecked({ entry: result.entry, resource: old.expectedResource, ...source }); setNotice('') }
    } catch (error) { if (valid()) setNotice(`检查保存结果失败：${message(error)}。可以重试。`) }
  }
  async function adoptChecked() {
    if (flight.current) return
    const old = current.current, { client: originalClient, epoch } = context.current
    const source = mobileKnowledgeDraftSource(originalClient, owner)
    if (!checked || !old.expectedResource || !sameTopicKnowledgeResource(checked.resource, old.expectedResource)
      || !old.scope || !source || !latest.current.connected || owner.recordIdentity() !== recordId
      || source.ownerInstanceId !== checked.ownerInstanceId || !sameMobileKnowledgeDraftScope(old.scope, checked.scope)
      || !sameMobileKnowledgeDraftScope(old.scope, source.scope)) { setNotice('没能采用这个版本：知识、Mac 或设备记录已变化。'); return }
    const originalCheck = checked, originalScope = old.scope
    const valid = () => {
      const now = mobileKnowledgeDraftSource(context.current.client, owner)
      return mounted.current && context.current.client === originalClient && context.current.epoch === epoch
        && owner.recordIdentity() === recordId && latest.current.connected && !!now
        && now.ownerInstanceId === originalCheck.ownerInstanceId && sameMobileKnowledgeDraftScope(now.scope, originalScope)
    }
    const expectedRevision = checked.entry?.revision ?? null
    const adopt = ({ baselinePending: _pending, ...value }: EditableDraft): EditableDraft => ({
      ...value, expectedRevision, blockedAttemptId: null
    })
    const adopted = adopt(old)
    flight.current = true
    preparingAdoption.current = true
    setAdopting(true)
    let confirmed = false
    try {
      const result = await retain(adopted, valid, false)
      confirmed = result.committed && valid()
      if (!confirmed) {
        if (mounted.current && owner.recordIdentity() === recordId && !conflict.current) await retain(old, undefined, false)
        if (mounted.current) setNotice('这个版本还没存到这台手机；请先复制正文，或重新采用。')
        return
      }
      setChecked(null); setNotice('已采用刚读到的版本，需要时再保存。')
    } finally {
      preparingAdoption.current = false
      flight.current = false
      const latestDraft = current.current
      if (confirmed && latestDraft === old) display(adopted)
      else if (latestDraft !== old) void retain(confirmed ? adopt(latestDraft) : latestDraft)
      if (mounted.current) setAdopting(false)
    }
  }

  async function save() {
    const old = current.current
    if (flight.current || old.blockedAttemptId) return
    if (!old.expectedResource) { setNotice('保存未发送：请选择具名原来源；正文仍可编辑和复制。'); return }
    if (old.baselinePending) { setNotice('还没确认编辑前的版本；请先检查保存结果并采用一个版本。'); return }
    const originalClient = context.current.client, source = mobileKnowledgeDraftSource(originalClient, owner)
    if (!originalClient?.forwardRpc || !latest.current.connected || !source || !old.scope
      || !sameMobileKnowledgeDraftScope(old.scope, source.scope) || owner.recordIdentity() !== recordId) {
      setNotice('保存未发送：知识、Mac 或设备记录不一致；正文仍可编辑和复制。'); return
    }
    let input
    try { input = freezeMobileKnowledgeInput({ topicId: old.topicId, entryId: old.entryId, ...authored(old),
      expectedRevision: old.expectedRevision, expectedResource: old.expectedResource }) }
    catch (error) { setNotice(`保存未发送：${message(error)} 当前正文保留。`); return }
    const attempt: MobileKnowledgeAttempt = { attemptId: randomClientRequestId(), ownerInstanceId: source.ownerInstanceId, input, phase: 'sending', issue: null }
    const epoch = context.current.epoch
    const sameOwner = () => {
      const now = mobileKnowledgeDraftSource(context.current.client, owner)
      return mounted.current && context.current.client === originalClient && context.current.epoch === epoch && latest.current.connected
        && owner.recordIdentity() === recordId && !!now && now.ownerInstanceId === attempt.ownerInstanceId
        && sameMobileKnowledgeDraftScope(now.scope, old.scope!)
    }
    const active = () => sameOwner() && current.current.attempts.some(value => value.attemptId === attempt.attemptId && same(value.input, input))
    const unknown = (issue: string) => ({ ...attempt, phase: 'unknown' as const, issue })
    const hold = (issue: string) => ({ ...current.current, blockedAttemptId: attempt.attemptId,
      attempts: [...current.current.attempts.filter(value => value.attemptId !== attempt.attemptId), unknown(issue)] })
    flight.current = true; setSaving(true); setChecked(null); setNotice('')
    try {
      const latestDraft = current.current
      const preserved = await retain({ ...latestDraft, attempts: [...latestDraft.attempts, attempt], blockedAttemptId: attempt.attemptId })
      if (!preserved.committed || !active()) {
        if (!preserved.committed) display({ ...current.current, blockedAttemptId: latestDraft.blockedAttemptId,
          attempts: current.current.attempts.filter(value => value.attemptId !== attempt.attemptId) })
        setNotice('保存未发送：请求还没存到这台手机，或连接已变化。')
        return
      }
      const result = parseTopicResult('topic.knowledge.write', await originalClient.forwardRpc('topic.knowledge.write', input, undefined, {
        runtimeId: source.scope.runtimeId, ownerInstanceId: source.ownerInstanceId
      }), input)
      if (!active()) return
      const now = current.current
      const settled = await retain({ ...now, expectedRevision: result.entry.revision, blockedAttemptId: null,
        attempts: now.attempts.filter(value => value.attemptId !== attempt.attemptId) })
      if (!sameOwner()) {
        const held = hold('Mac 已确认，但页面所属的连接已变化，这次确认没有写入新记录。')
        if (owner.recordIdentity() === recordId && mounted.current) await retain(held)
        else display(held)
        return
      }
      if (!settled.committed) {
        await retain(hold('Mac 已确认保存，但这台手机还没记下确认。'))
        if (sameOwner()) setNotice('Mac 已确认保存，但这台手机还没记下确认；请核对请求。')
        return
      }
      if (sameOwner()) {
        const now = current.current, keepEditing = !same(authored(now), authored({ ...now, ...input, scope: now.scope, authoringScope: input.scope ?? '' }))
        setNotice('知识已保存。'); latest.current.onSaved(result.entry, keepEditing)
      }
    } catch (error) {
      if (!active()) return
      await retain(hold(message(error)))
      if (mounted.current) setNotice('')
    } finally { flight.current = false; if (mounted.current) setSaving(false) }
  }
  const choices = initial.current.choices.filter(value => !draft.scope || !sameMobileKnowledgeDraftScope(value.scope, draft.scope) || !sameResource(value.expectedResource, draft.expectedResource))
  const copies = owner.recordIdentity() === recordId ? (owner.snapshot().record.knowledgeDraftConflicts ?? []).filter(value =>
    value.topicId === draft.topicId && value.entryId === draft.entryId && draft.scope
    && sameMobileKnowledgeDraftScope(value.scope, draft.scope) && sameResource(value.expectedResource, draft.expectedResource)) : []
  return { draft, draftKey, storageIssue, sourceIssue, notice, saving, adopting, checked, edit, save, inspect, adoptChecked, retainedDraft, canReplace, confirmCopy, canChooseSource, chooseSource,
    storageConflict: conflict.current !== null, keepDeviceConflict, choices, chooseStored, copies, localCopies }
}
