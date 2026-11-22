import { MobileNotice } from '../notices/MobileNotice'
import { mintObjectId } from '@agentmux/core/object-id'
import { useCallback, useEffect, useId, useReducer, useRef, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { TextInput } from '@agentmux/client-ui/input'
import { useContentCopyAction } from '@agentmux/client-ui/use-content-copy-action'
import { Notice } from '@agentmux/client-ui/components/Notice'
import { useMarkdownCopyText } from '@agentmux/client-ui/platform'
import type { KnowledgeTopic, TopicCategory } from '@agentmux/core/control'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import { readTopicsSource, type TopicsRpc } from './topics-source'
import { useMobileWebUpdateSafetyOwner } from '../mobile-web/update-safety'
import { getDeviceWorkface } from '../recovery/device-workface'
import { sameMobileKnowledgeDraftScope, type MobileKnowledgeDraftScope } from '../recovery/knowledge-drafts'
import { organizationCategory, organizationDraftScopeKey, organizationTopic, sameOrganizationCategory, sameOrganizationTopic,
  type MobileTopicOrganizationDraft, type OrganizationAction, type OrganizationCategory } from '../recovery/topic-organization-drafts'
import './topic-organization.css'

const ThemeActionMoreIcon = semanticIconComponent('action.more')

type Intent = { action: OrganizationAction; rpc: TopicsRpc; portOwner: AgentMuxHostedClient | null
  scope: MobileKnowledgeDraftScope | null; destinations: OrganizationCategory[] }
type Draft = Omit<MobileTopicOrganizationDraft, 'scope'> & {
  rpc: TopicsRpc | null; portOwner: AgentMuxHostedClient | null; scope: MobileKnowledgeDraftScope | null; destinations: OrganizationCategory[]
  phase: 'editing' | 'saving' | 'unknown' | 'settled'; checking: boolean
  checked: false | { revision: string | null; spatialRevision: number }; issue: string
}
export type TopicOrganizationSource = { topic: KnowledgeTopic; rpc: TopicsRpc }
type Screen = 'menu' | { key: string; requested?: Intent }
type Retention = 'saved' | 'unavailable' | 'conflict' | 'unscoped'
type LocalDraft = {
  key: string; draft: Draft | null; committed: MobileTopicOrganizationDraft | null
  tail: Promise<Retention>; unbacked: boolean; storageIssue: string
}
const draftKey = (scope: MobileKnowledgeDraftScope | null) => scope ? organizationDraftScopeKey(scope) : ''

const actionTitles = { 'category-create': '新建分类', 'topic-create': '新建 Topic', 'category-rename': '重命名分类', 'topic-move': '移动 Topic' } as const
const initialTitle = (action: OrganizationAction) => action.kind === 'category-rename' ? action.category.title : ''
const hasChanges = (draft: Draft) => draft.title !== initialTitle(draft.action) || Boolean(draft.destination)
const targetName = (action: OrganizationAction) => 'category' in action ? action.category.title : 'topic' in action ? action.topic.title : null
const actionLabel = (action: OrganizationAction) => [actionTitles[action.kind], targetName(action)].filter(Boolean).join(' · ')
function actionKey(action: OrganizationAction): string {
  const target = 'category' in action ? [action.category.hostId, action.category.spaceId, action.category.categoryId]
    : 'topic' in action ? [action.topic.hostId, action.topic.zoneId, action.topic.topicId] : []
  return JSON.stringify([action.kind, ...target])
}
function retainedData({ scope, action, newId, title, destination, revision, spatialRevision, pending }: Draft) {
  return { scope, action, newId, title, destination, revision, spatialRevision, pending }
}

/** The draft, its frozen action, and the request to switch have the same local owner. */
export function MobileTopicOrganization({ rpc, client, categories, category, topic, onChanged, onRefresh, visible = true, onBackChange }: {
  rpc: TopicsRpc; categories: TopicCategory[]; category: TopicCategory | null; topic: TopicOrganizationSource | null; onChanged(): void; onRefresh?: () => void
  client: AgentMuxHostedClient | null
  visible?: boolean; onBackChange?(back: (() => void) | null): void
}) {
  const slots = useRef(new Map<string, LocalDraft>())
  const [, render] = useReducer((value: number) => value + 1, 0)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const owner = getDeviceWorkface()
  const recordId = useRef(owner.recordIdentity()).current
  const attached = useRef({ client, rpc }); attached.current = { client, rpc }
  const copyText = useMarkdownCopyText()
  const [screen, setScreen] = useState<Screen>('menu'), headingId = useId()
  const [unavailableMove, setUnavailableMove] = useState<TopicOrganizationSource | null>(null)
  const open = screen !== 'menu'
  const close = useCallback(() => setScreen('menu'), [])
  useEffect(() => {
    if (!visible || !onBackChange) return
    onBackChange(open ? close : null)
    return () => onBackChange(null)
  }, [visible, onBackChange, open, close])
  const scope = readTopicsSource(client, owner)?.scope ?? null
  const scopeKey = draftKey(scope)
  function publish() { if (mounted.current) render() }
  function setDraft(slot: LocalDraft, value: Draft | null) { slot.draft = value; publish() }
  function openDraft(slot: LocalDraft) { setUnavailableMove(null); setScreen({ key: slot.key }) }

  function localFor(key: string, recovered?: { draft: MobileTopicOrganizationDraft; issue: string | null }): LocalDraft {
    const existing = slots.current.get(key)
    if (existing) return existing
    const slot: LocalDraft = { key, draft: null, committed: null, tail: Promise.resolve('saved'), unbacked: false, storageIssue: '' }
    let original = recovered
    if (!original && key && owner.recordIdentity() === recordId) {
      const snapshot = owner.snapshot()
      const draft = snapshot.record.topicOrganizationDrafts?.find(value => organizationDraftScopeKey(value.scope) === key)
      if (draft) original = { draft, issue: snapshot.issue }
    }
    if (original) {
      const { draft: saved, issue } = original
      slot.committed = saved
      slot.draft = { ...saved, rpc: null, portOwner: null, destinations: saved.destination ? [saved.destination] : [],
        phase: saved.pending ? 'unknown' : 'editing', checking: false, checked: false,
        issue: saved.pending ? '上次操作结果未确认，请检查原操作。' : '' }
      if (issue) {
        slot.unbacked = true
        slot.storageIssue = '暂时读不到设备记录，这份管理稿来自本页已知的内容；可编辑和复制。'
      }
    }
    slots.current.set(key, slot)
    return slot
  }
  useEffect(() => {
    if (owner.recordIdentity() !== recordId) return
    const snapshot = owner.snapshot()
    let added = false
    for (const saved of snapshot.record.topicOrganizationDrafts ?? []) {
      const key = organizationDraftScopeKey(saved.scope)
      if (slots.current.has(key)) continue
      localFor(key, { draft: saved, issue: snapshot.issue })
      added = true
    }
    if (added) publish()
  }, [owner, recordId, scopeKey])

  function retain(slot: LocalDraft, next: Draft | null, source: Draft): Promise<Retention> {
    slot.unbacked = true
    const issue = (value: string) => { slot.storageIssue = value; publish() }
    const job: Promise<Retention> = slot.tail.then(async () => {
      if (!source.scope) {
        issue('还没确认原 Mac，这份管理内容保留在本页；请复制保全。')
        return 'unscoped'
      }
      try {
        const result = await owner.editTopicOrganizationDraft(slot.committed,
          next ? { ...retainedData(next), scope: source.scope } : null, recordId)
        if (!result.applied) { issue('另一页已保存原管理稿。本页内容保留，请复制后核对两份。'); return 'conflict' }
        slot.committed = result.draft
        if (slot.tail === job) { slot.unbacked = false; issue('') }
        return 'saved'
      } catch {
        issue('设备还没确认保全这份管理内容；本页可继续编辑和复制。')
        return 'unavailable'
      }
    })
    slot.tail = job
    return job
  }
  function edit(slot: LocalDraft, draft: Draft) {
    if (slot.draft?.phase !== 'editing') return
    setDraft(slot, draft)
    void retain(slot, hasChanges(draft) || draft.pending ? draft : null, draft)
  }
  useMobileWebUpdateSafetyOwner(() => {
    const retained = [...slots.current.values()]
    if (retained.some(slot => slot.draft?.phase === 'saving')) return 'Topic 原操作仍在保存，请等这次请求结束再更新网页。'
    if (retained.some(slot => slot.draft && slot.unbacked)) return 'Topic 管理内容还没确认存到设备。可复制原稿，重试设备保存后再更新。'
    return null
  })
  function start(intent: Intent) {
    const slot = localFor(draftKey(intent.scope)), { action } = intent, prior = slot.draft
    if (prior) void retain(slot, null, prior)
    setDraft(slot, { ...intent, newId: mintObjectId(), title: initialTitle(action), destination: null,
      pending: null, phase: 'editing', checking: false, checked: false, issue: '',
      revision: action.kind === 'category-rename' ? action.category.revision : null,
      spatialRevision: action.kind === 'topic-move' ? action.topic.spatialRevision : 0 })
    openDraft(slot)
  }
  function begin(action: OrganizationAction) {
    setUnavailableMove(null)
    const slot = localFor(scopeKey), current = slot.draft
    if (current && current.rpc === rpc && actionKey(current.action) === actionKey(action) &&
        (current.phase !== 'editing' || hasChanges(current))) { openDraft(slot); return }
    const requested: Intent = { action, rpc, portOwner: client, scope,
      destinations: action.kind === 'topic-move' ? categories.filter(category => category.hostId === action.topic.hostId).map(organizationCategory) : [] }
    if (current && (current.phase !== 'editing' || hasChanges(current))) { setScreen({ key: slot.key, requested }); return }
    start(requested)
  }
  function beginMove(source: TopicOrganizationSource) {
    if (source.rpc !== rpc) { setUnavailableMove(source); return }
    begin({ kind: 'topic-move', topic: organizationTopic(source.topic) })
  }
  async function bindPort(current: Draft) {
    const unavailable = () => new Error('还没确认原 Mac 或原管理目标；可以复制保全，回到原连接后重查。')
    const retained = current.portOwner && current.rpc ? { client: current.portOwner, rpc: current.rpc } : null
    const start = retained ?? attached.current, originalScope = current.scope
    const original = start.client?.runtimeOwnerIdentity()
    if (!originalScope || original?.availability !== 'connected' || original.runtimeId !== originalScope.runtimeId || !original.ownerInstanceId) throw unavailable()
    const fence = { runtimeId: original.runtimeId, ownerInstanceId: original.ownerInstanceId }
    const port: TopicsRpc = (method, input, context) => start.rpc(method, input, context, fence)
    const valid = () => {
      const live = start.client?.runtimeOwnerIdentity()
      if (!mounted.current || owner.recordIdentity() !== recordId || live?.availability !== 'connected' ||
          live.ownerInstanceId !== fence.ownerInstanceId || live.runtimeId !== fence.runtimeId) return false
      if (retained) return true
      const observed = readTopicsSource(attached.current.client, owner)
      return attached.current.rpc === start.rpc && attached.current.client === start.client
        && !!observed && sameMobileKnowledgeDraftScope(originalScope, observed.scope)
    }
    if (!valid()) throw unavailable()
    const action = current.action
    if (action.kind === 'topic-move') {
      const result = await port('topic.inspect', { topicId: action.topic.topicId })
      if (!result.topic || result.topic.readError || !sameOrganizationTopic(action.topic, result.topic)) throw unavailable()
    }
    const required = 'category' in action ? action.category : current.destination
    if (required) {
      const result = await port('topic.category.ls', {})
      if (!result.categories.some(value => !value.readError && sameOrganizationCategory(required, value))) throw unavailable()
    }
    if (!valid()) throw unavailable()
    return { port, valid, fence }
  }
  async function finish(slot: LocalDraft, current = slot.draft) {
    if (!current) return
    if (current.scope && await retain(slot, null, current) !== 'saved') {
      setDraft(slot, { ...current, phase: 'settled', issue: '原目标已确认，设备记录还没更新。可以重试结束编辑。' }); return
    }
    setDraft(slot, null)
    if (mounted.current) {
      setScreen(value => value !== 'menu' && value.key === slot.key ? 'menu' : value)
      const shown = readTopicsSource(attached.current.client, owner)
      if (shown && current.scope && sameMobileKnowledgeDraftScope(shown.scope, current.scope)) onChanged()
    }
  }
  async function save(slot: LocalDraft) {
    const current = slot.draft
    if (!current || current.phase !== 'editing') return
    const { action: original, newId, title, destination, revision, spatialRevision } = current
    if (original.kind === 'topic-move' ? !destination : !title.trim()) {
      setDraft(slot, { ...current, issue: '请选择目标分类或填写名称。' }); return
    }
    if (original.kind === 'category-rename' && !revision) {
      setDraft(slot, { ...current, phase: 'unknown', issue: '分类版本还没确认，请先检查操作结果再继续。' }); return
    }
    let sending: Draft = { ...current, phase: 'saving', issue: '' }
    setDraft(slot, sending)
    let dispatched = false
    try {
      const { port, valid, fence } = await bindPort(current)
      sending = { ...sending, pending: { attemptId: mintObjectId(), ownerInstanceId: fence.ownerInstanceId } }
      setDraft(slot, sending)
      const retained = await retain(slot, sending, sending)
      if (!valid() || retained !== 'saved') {
        if (retained === 'saved' && mounted.current) await retain(slot, current, current)
        setDraft(slot, { ...current, issue: '本次保存尚未发送，请核对连接或原设备记录。' }); return
      }
      dispatched = true
      if (original.kind === 'category-create') await port('topic.category.create', { categoryId: newId, title: title.trim() })
      else if (original.kind === 'topic-create') await port('topic.create', { topicId: newId, categoryId: original.category.categoryId, title: title.trim() })
      else if (original.kind === 'category-rename') await port('topic.category.rename', { categoryId: original.category.categoryId, expectedRevision: revision!, title: title.trim() })
      else await port('topic.move', { topicId: original.topic.topicId, categoryId: destination!.categoryId, expectedRevision: spatialRevision })
      if (!valid()) throw new Error('收到结果时原连接已变化')
      await finish(slot, sending)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setDraft(slot, dispatched ? { ...sending, phase: 'unknown', checked: false, issue: `操作未确认：${message}。请先检查操作结果。` }
        : { ...current, issue: message })
    }
  }
  async function inspect(slot: LocalDraft) {
    const current = slot.draft
    if (!current || current.phase !== 'unknown' || current.checking) return
    const { action: original, newId } = current
    setDraft(slot, { ...current, checking: true, checked: false })
    try {
      const { port, valid } = await bindPort(current)
      if (original.kind === 'topic-create' || original.kind === 'topic-move') {
        const topicId = original.kind === 'topic-create' ? newId : original.topic.topicId
        const hostId = original.kind === 'topic-create' ? original.category.hostId : original.topic.hostId
        const result = await port('topic.inspect', { topicId })
        if (!valid()) throw new Error('读取结果到达时原连接已变化')
        const found = result.topic
        if (result.unavailable.length || found && (found.topicId !== topicId || found.hostId !== hostId || found.readError ||
            original.kind === 'topic-move' && found.zoneId !== original.topic.zoneId)) {
          setDraft(slot, { ...current, checking: false, checked: false, issue: '原 Topic 的结果暂未确认，可以重查。' }); return
        }
        const destination = original.kind === 'topic-create' ? original.category : current.destination
        const matched = Boolean(found && destination && found.categorySpaceIds.length === 1 && found.categorySpaceIds[0] === destination.spaceId &&
          (original.kind === 'topic-move' || found.title === current.title.trim()))
        const canContinue = original.kind === 'topic-create' ? found === null : Boolean(found && destination &&
          found.categorySpaceIds.length === original.topic.categorySpaceIds.length &&
          found.categorySpaceIds.every(spaceId => original.topic.categorySpaceIds.includes(spaceId)))
        setDraft(slot, { ...current, checking: false, phase: matched ? 'settled' : 'unknown',
          checked: !matched && canContinue && { revision: current.revision, spatialRevision: found?.spatialRevision ?? current.spatialRevision },
          issue: matched ? `原目标已确认：${found!.title} · ${destination!.title}。` : canContinue
            ? '已核对，原目标尚未达成。可以采用检查结果继续。' : '原 Topic 的当前状态与草稿冲突或尚未确认，可以重查。' })
      } else {
        const result = await port('topic.category.ls', {})
        if (!valid()) throw new Error('读取结果到达时原连接已变化')
        const found = result.categories.find(value => value.categoryId === (original.kind === 'category-create' ? newId : original.category.categoryId))
        if (result.unavailable.length || found && (found.readError || !found.revision || original.kind === 'category-rename' && !sameOrganizationCategory(found, original.category))) {
          setDraft(slot, { ...current, checking: false, checked: false, issue: '原分类的结果暂未确认，可以重查。' }); return
        }
        const matched = found?.title === current.title.trim()
        const canContinue = original.kind === 'category-create' ? !found : found?.title === original.category.title
        setDraft(slot, { ...current, checking: false, phase: matched ? 'settled' : 'unknown',
          checked: !matched && canContinue && { revision: found?.revision ?? current.revision, spatialRevision: current.spatialRevision },
          issue: matched ? `原目标已确认：${found!.title}。` : canContinue
            ? '已核对，原目标尚未达成。可以采用检查结果继续。' : '原分类的当前名称与草稿冲突或尚未确认，可以重查。' })
      }
    } catch (error) {
      setDraft(slot, { ...current, checking: false, checked: false, issue: `操作结果读取失败：${error instanceof Error ? error.message : String(error)}。可以重试。` })
    }
  }
  async function adoptCheck(slot: LocalDraft) {
    const current = slot.draft
    if (!current?.checked || current.phase !== 'unknown' || current.checking) return
    setDraft(slot, { ...current, checking: true })
    const editing: Draft = { ...current, ...current.checked, pending: null, phase: 'editing', checked: false, checking: false,
      issue: '已采用检查结果；继续操作须明确确认保存。' }
    if (await retain(slot, editing, current) === 'saved') setDraft(slot, editing)
    else setDraft(slot, { ...current, checking: false, issue: '设备还没确认采用检查结果，原请求仍可核对。' })
  }
  const selected = screen === 'menu' ? undefined : slots.current.get(screen.key)
  const draft = selected?.draft
  const savedSlots = open ? [] : [...slots.current.values()].filter(slot => slot.draft)
  const primary = savedSlots.find(slot => slot.key === scopeKey) ?? (savedSlots.length === 1 ? savedSlots[0] : undefined)
  const requested = screen === 'menu' ? undefined : screen.requested
  const storageIssue = selected?.storageIssue
  const draftCopy = useContentCopyAction(draft, copyText)
  const canCopyDraft = copyText && (storageIssue || draft?.issue)
  const copyIssue = draftCopy.state === 'copied' ? '已复制本页管理内容。'
    : draftCopy.state === 'failed' ? '复制未确认，本页的原管理内容保留。' : ''
  const original = draft?.action
  const target = original ? targetName(original) : null
  const busy = draft?.phase === 'saving', unknown = draft?.phase === 'unknown', settled = draft?.phase === 'settled'
  const protectedDraft = busy || unknown || settled
  const needsDestination = original?.kind === 'topic-move' && !draft?.destination
  const destinations = draft && !draft.rpc && original?.kind === 'topic-move' && scope && draft.scope && sameMobileKnowledgeDraftScope(scope, draft.scope)
    ? [...(draft.destination ? [draft.destination] : []), ...categories.filter(value => value.hostId === original.topic.hostId && value.categoryId !== draft.destination?.categoryId).map(organizationCategory)]
    : draft?.rpc ? draft.destinations : draft?.destination ? [draft.destination] : []
  return <details className="mobile-topic-organization" onToggle={event => { if (!event.currentTarget.open) close() }}>
    <summary aria-label="Topics 更多操作" title="更多操作"><ThemeActionMoreIcon size={18} aria-hidden="true" /></summary>
    {!open && <div className="mobile-topics-actions"><button onClick={() => begin({ kind: 'category-create' })}>新建分类</button>
      {onRefresh && <button onClick={onRefresh}>刷新目录</button>}
      {category && <><button onClick={() => begin({ kind: 'topic-create', category: organizationCategory(category) })}>新建 Topic</button><button onClick={() => begin({ kind: 'category-rename', category: organizationCategory(category) })}>重命名分类</button></>}
      {topic && <button onClick={() => beginMove(topic)}>移动 Topic</button>}
      {primary && <button onClick={() => openDraft(primary)}>继续管理草稿</button>}
      {savedSlots.filter(slot => slot !== primary).map(slot => <button key={slot.key} onClick={() => openDraft(slot)}>
        {slot.draft!.phase === 'editing' ? '继续原管理草稿' : '查看原操作'} · {actionLabel(slot.draft!.action)}
      </button>)}
      {unavailableMove && topic?.rpc === unavailableMove.rpc && topic.rpc !== rpc &&
        topic.topic.zoneId === unavailableMove.topic.zoneId && topic.topic.topicId === unavailableMove.topic.topicId &&
        <p className="mobile-topic-organization__source-issue" role="status">{unavailableMove.topic.title} 的连接来源未确认。请回到原连接，或从当前目录选择要移动的 Topic。</p>}</div>}
    {selected && draft && requested && <section className="mobile-topic-editor mobile-topic-organization__choice" aria-labelledby={headingId}>
      <h2 id={headingId}>{busy ? '原操作正在保存' : unknown ? '先核对原操作' : settled ? '原目标已核对' : '要切换管理操作吗？'}</h2>
      <dl><div><dt>{protectedDraft ? '原操作' : '未保存草稿'}</dt><dd>{actionLabel(draft.action)}</dd></div>
        <div><dt>新请求</dt><dd>{actionLabel(requested.action)}</dd></div></dl>
      <div className="mobile-topic-organization__actions">
        <button type="button" onClick={() => openDraft(selected)}>{protectedDraft ? '查看原操作' : '继续原草稿'}</button>
        {protectedDraft ? <button type="button" onClick={close}>返回目录</button>
          : <button type="button" onClick={() => start(requested)}>放弃草稿并切换</button>}
      </div>
    </section>}
    {selected && draft && original && <div hidden={Boolean(requested)}><form className="mobile-topic-editor" onSubmit={event => { event.preventDefault(); void save(selected) }}>
      <h2>{actionTitles[original.kind]}</h2>
      {target && <p className="mobile-topic-organization__target"><span>{original.kind === 'topic-create' ? '保存到分类' : original.kind === 'topic-move' ? '原 Topic' : '原分类'}</span><strong>{target}</strong></p>}
      {original.kind === 'topic-move' ? <label>目标分类<select aria-label="目标分类" value={draft.destination?.categoryId ?? ''} disabled={protectedDraft}
        onChange={event => edit(selected, { ...draft, destination: destinations.find(value => value.categoryId === event.target.value) ?? null })}>
        <option value="">选择分类</option>{destinations.map(value => <option key={value.categoryId} value={value.categoryId}>{value.title}</option>)}</select></label>
        : <label>名称<TextInput aria-label="分类或 Topic 名称" maxLength={120} value={draft.title} readOnly={protectedDraft} onChange={event => edit(selected, { ...draft, title: event.target.value })} /></label>}
      {needsDestination && <small>选择目标分类后可确认保存。</small>}
      {draft.issue && <MobileNotice kind="feedback" identity={[draft.issue]} className="mobile-topics-issue" role="status">{draft.issue}</MobileNotice>}
      {storageIssue && <MobileNotice kind="feedback" identity={[storageIssue]} className="mobile-topics-issue" role="status">{storageIssue}</MobileNotice>}
      {storageIssue && !busy && <button type="button" onClick={() => { void retain(selected, draft, draft) }}>重试设备保存</button>}
      {(canCopyDraft || copyIssue) && <div className="mobile-topic-copy-action">
        {canCopyDraft && <button type="button" onClick={() => {
          void draftCopy.copy(JSON.stringify(retainedData(draft), null, 2))
        }}>复制管理内容</button>}
        {copyIssue && <Notice appearance="row" tone={draftCopy.state === 'copied' ? 'success' : 'error'} messageRole="status">{copyIssue}</Notice>}
      </div>}
      {unknown && <button type="button" disabled={draft.checking} onClick={() => { void inspect(selected) }}>{draft.checking ? '检查中…' : '检查操作结果'}</button>}
      {unknown && draft.checked && <button type="button" disabled={draft.checking} onClick={() => { void adoptCheck(selected) }}>以检查结果为基准继续</button>}
      <div className="mobile-topic-organization__actions"><button type="button" onClick={close}>保留草稿并返回</button>
        {!settled && <button type="submit" disabled={busy || unknown || needsDestination}>{busy ? '保存中…' : '确认保存'}</button>}
        {settled && <button type="button" onClick={() => { void finish(selected) }}>刷新目录并结束本次编辑</button>}
      </div>
    </form></div>}
  </details>
}
