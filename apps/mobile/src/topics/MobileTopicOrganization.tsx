import { MobileNotice } from '../notices/MobileNotice'
import { mintObjectId } from '@agentmux/core/object-id'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { TextInput } from '@agentmux/client-ui/input'
import type { KnowledgeTopic, TopicCategory } from '@agentmux/core/control'
import type { TopicsRpc } from './MobileTopicKnowledge'
import { useMobileWebUpdateSafetyOwner } from '../mobile-web/update-safety'
import './topic-organization.css'

const ThemeActionMoreIcon = semanticIconComponent('action.more')

type Action = { kind: 'category-create' } | { kind: 'topic-create'; category: TopicCategory }
  | { kind: 'category-rename'; category: TopicCategory } | { kind: 'topic-move'; topic: KnowledgeTopic }
type Intent = { action: Action; rpc: TopicsRpc; destinations: TopicCategory[] }
type Draft = Intent & {
  newId: string; title: string; destination: string; revision: string | null; spatialRevision: number
  phase: 'editing' | 'saving' | 'unknown' | 'settled'; checking: boolean; checked: boolean; issue: string
}
export type TopicOrganizationSource = { topic: KnowledgeTopic; rpc: TopicsRpc }
type Screen = 'menu' | 'editor' | { requested: Intent }
const actionTitles = { 'category-create': '新建分类', 'topic-create': '新建 Topic', 'category-rename': '重命名分类', 'topic-move': '移动 Topic' } as const
const initialTitle = (action: Action) => action.kind === 'category-rename' ? action.category.title : ''
const hasChanges = (draft: Draft) => draft.title !== initialTitle(draft.action) || Boolean(draft.destination)
const targetName = (action: Action) => 'category' in action ? action.category.title : 'topic' in action ? action.topic.title : null
const actionLabel = (action: Action) => [actionTitles[action.kind], targetName(action)].filter(Boolean).join(' · ')
function actionKey(action: Action): string {
  const target = 'category' in action ? [action.category.hostId, action.category.categoryId]
    : 'topic' in action ? [action.topic.hostId, action.topic.zoneId, action.topic.topicId] : []
  return JSON.stringify([action.kind, ...target])
}

/** The draft, its frozen action, and the request to switch have the same local owner. */
export function MobileTopicOrganization({ rpc, categories, category, topic, onChanged, onRefresh, visible = true, onBackChange }: {
  rpc: TopicsRpc; categories: TopicCategory[]; category: TopicCategory | null; topic: TopicOrganizationSource | null; onChanged(): void; onRefresh?: () => void
  visible?: boolean; onBackChange?(back: (() => void) | null): void
}) {
  const [draft, renderDraft] = useState<Draft | null>(null)
  const local = useRef<Draft | null>(null)
  const [screen, setScreen] = useState<Screen>('menu'), headingId = useId()
  const [unavailableMove, setUnavailableMove] = useState<TopicOrganizationSource | null>(null)
  const open = screen !== 'menu'
  const close = useCallback(() => setScreen('menu'), [])
  useEffect(() => {
    if (!visible || !onBackChange) return
    onBackChange(open ? close : null)
    return () => onBackChange(null)
  }, [visible, onBackChange, open, close])
  function setDraft(value: Draft | null) { local.current = value; renderDraft(value) }
  useMobileWebUpdateSafetyOwner(() => {
    const current = local.current
    if (!current || current.phase === 'settled') return null
    if (current.phase === 'saving' || current.phase === 'unknown') return 'Topic 操作还在进行或还没确认；请先核对结果，再更新网页。'
    if (hasChanges(current)) return 'Topic 管理有未保存的草稿；请先保存、清空或撤销修改，再更新网页。'
    return null
  })
  function start(intent: Intent) {
    const { action } = intent
    setDraft({ ...intent, newId: mintObjectId(), title: initialTitle(action), destination: '', phase: 'editing', checking: false, checked: false, issue: '',
      revision: action.kind === 'category-rename' ? action.category.revision : null,
      spatialRevision: action.kind === 'topic-move' ? action.topic.spatialRevision : 0 })
    setScreen('editor')
  }
  function begin(action: Action) {
    setUnavailableMove(null)
    const current = local.current
    if (current && current.rpc === rpc && actionKey(current.action) === actionKey(action) &&
        (current.phase !== 'editing' || hasChanges(current))) { setScreen('editor'); return }
    const requested = { action, rpc, destinations: action.kind === 'topic-move' ? categories.filter(category => category.hostId === action.topic.hostId) : [] }
    if (current && (current.phase !== 'editing' || hasChanges(current))) { setScreen({ requested }); return }
    start(requested)
  }
  function beginMove(source: TopicOrganizationSource) {
    if (source.rpc !== rpc) { setUnavailableMove(source); return }
    begin({ kind: 'topic-move', topic: source.topic })
  }
  function finish() { setDraft(null); close(); onChanged() }
  async function save() {
    const current = local.current
    if (!current || current.phase !== 'editing') return
    const { action: original, newId, title, destination, revision, spatialRevision } = current
    if (original.kind === 'topic-move' ? !current.destinations.some(category => category.categoryId === destination) : !title.trim()) {
      setDraft({ ...current, issue: '请选择目标分类或填写名称。' }); return
    }
    if (original.kind === 'category-rename' && !revision) {
      setDraft({ ...current, phase: 'unknown', issue: '分类版本还没确认，请先检查操作结果再继续。' }); return
    }
    setDraft({ ...current, phase: 'saving', issue: '' })
    try {
      if (original.kind === 'category-create') await current.rpc('topic.category.create', { categoryId: newId, title: title.trim() })
      else if (original.kind === 'topic-create') await current.rpc('topic.create', { topicId: newId, categoryId: original.category.categoryId, title: title.trim() })
      else if (original.kind === 'category-rename') await current.rpc('topic.category.rename', { categoryId: original.category.categoryId, expectedRevision: revision!, title: title.trim() })
      else await current.rpc('topic.move', { topicId: original.topic.topicId, categoryId: destination, expectedRevision: spatialRevision })
      finish()
    } catch (error) {
      setDraft({ ...current, phase: 'unknown', checked: false, issue: `操作未确认：${error instanceof Error ? error.message : String(error)}。请先检查操作结果。` })
    }
  }
  async function inspect() {
    const current = local.current
    if (!current || current.phase !== 'unknown' || current.checking) return
    const { action: original, newId } = current
    setDraft({ ...current, checking: true, checked: false })
    try {
      if (original.kind === 'topic-create' || original.kind === 'topic-move') {
        const topicId = original.kind === 'topic-create' ? newId : original.topic.topicId
        const hostId = original.kind === 'topic-create' ? original.category.hostId : original.topic.hostId
        const result = await current.rpc('topic.inspect', { topicId })
        const found = result.topic
        if (result.unavailable.length || found && (found.topicId !== topicId || found.hostId !== hostId || found.readError ||
            original.kind === 'topic-move' && found.zoneId !== original.topic.zoneId)) {
          setDraft({ ...current, checking: false, checked: false, issue: '原 Topic 的结果暂未确认，可以重查。' }); return
        }
        const destination = original.kind === 'topic-create' ? original.category
          : current.destinations.find(category => category.categoryId === current.destination)
        const matched = Boolean(found && destination && found.categorySpaceIds.length === 1 && found.categorySpaceIds[0] === destination.spaceId &&
          (original.kind === 'topic-move' || found.title === current.title.trim()))
        const canContinue = original.kind === 'topic-create' ? found === null : Boolean(found && destination &&
          found.categorySpaceIds.length === original.topic.categorySpaceIds.length &&
          found.categorySpaceIds.every(spaceId => original.topic.categorySpaceIds.includes(spaceId)))
        setDraft({ ...current, checking: false, phase: matched ? 'settled' : 'unknown',
          spatialRevision: found?.spatialRevision ?? current.spatialRevision, checked: !matched && canContinue,
          issue: matched ? `原目标已确认：${found!.title} · ${destination!.title}。` : canContinue
            ? '已核对，原目标尚未达成。可以采用检查结果继续。' : '原 Topic 的当前状态与草稿冲突或尚未确认，可以重查。' })
      } else {
        const result = await current.rpc('topic.category.ls', {})
        const found = result.categories.find(value => value.categoryId === (original.kind === 'category-create' ? newId : original.category.categoryId))
        if (result.unavailable.length || found && (found.readError || !found.revision || original.kind === 'category-rename' && found.hostId !== original.category.hostId)) {
          setDraft({ ...current, checking: false, checked: false, issue: '原分类的结果暂未确认，可以重查。' }); return
        }
        const matched = found?.title === current.title.trim()
        const canContinue = original.kind === 'category-create' ? !found : found?.title === original.category.title
        setDraft({ ...current, checking: false, phase: matched ? 'settled' : 'unknown',
          revision: found?.revision ?? current.revision, checked: !matched && canContinue,
          issue: matched ? `原目标已确认：${found!.title}。` : canContinue
            ? '已核对，原目标尚未达成。可以采用检查结果继续。' : '原分类的当前名称与草稿冲突或尚未确认，可以重查。' })
      }
    } catch (error) {
      setDraft({ ...current, checking: false, checked: false, issue: `操作结果读取失败：${error instanceof Error ? error.message : String(error)}。可以重试。` })
    }
  }
  const original = draft?.action
  const target = original ? targetName(original) : null
  const busy = draft?.phase === 'saving', unknown = draft?.phase === 'unknown', settled = draft?.phase === 'settled'
  const protectedDraft = busy || unknown || settled
  const needsDestination = original?.kind === 'topic-move' && !draft?.destination
  return <details className="mobile-topic-organization" onToggle={event => { if (!event.currentTarget.open) close() }}>
    <summary aria-label="Topics 更多操作" title="更多操作"><ThemeActionMoreIcon size={18} aria-hidden="true" /></summary>
    {!open && <div className="mobile-topics-actions"><button onClick={() => begin({ kind: 'category-create' })}>新建分类</button>
      {onRefresh && <button onClick={onRefresh}>刷新目录</button>}
      {category && <><button onClick={() => begin({ kind: 'topic-create', category })}>新建 Topic</button><button onClick={() => begin({ kind: 'category-rename', category })}>重命名分类</button></>}
      {topic && <button onClick={() => beginMove(topic)}>移动 Topic</button>}
      {draft && <button onClick={() => { setUnavailableMove(null); setScreen('editor') }}>继续管理草稿</button>}
      {unavailableMove && topic?.rpc === unavailableMove.rpc && topic.rpc !== rpc &&
        topic.topic.zoneId === unavailableMove.topic.zoneId && topic.topic.topicId === unavailableMove.topic.topicId &&
        <p className="mobile-topic-organization__source-issue" role="status">{unavailableMove.topic.title} 的连接来源未确认。请回到原连接，或从当前目录选择要移动的 Topic。</p>}</div>}
    {draft && typeof screen === 'object' && <section className="mobile-topic-editor mobile-topic-organization__choice" aria-labelledby={headingId}>
      <h2 id={headingId}>{busy ? '原操作正在保存' : unknown ? '先核对原操作' : settled ? '原目标已核对' : '要切换管理操作吗？'}</h2>
      <dl><div><dt>{protectedDraft ? '原操作' : '未保存草稿'}</dt><dd>{actionLabel(draft.action)}</dd></div>
        <div><dt>新请求</dt><dd>{actionLabel(screen.requested.action)}</dd></div></dl>
      <div className="mobile-topic-organization__actions">
        <button type="button" onClick={() => setScreen('editor')}>{protectedDraft ? '查看原操作' : '继续原草稿'}</button>
        {protectedDraft ? <button type="button" onClick={close}>返回目录</button>
          : <button type="button" onClick={() => start(screen.requested)}>放弃草稿并切换</button>}
      </div>
    </section>}
    {draft && original && <div hidden={screen !== 'editor'}><form className="mobile-topic-editor" onSubmit={event => { event.preventDefault(); void save() }}>
      <h2>{actionTitles[original.kind]}</h2>
      {target && <p className="mobile-topic-organization__target"><span>{original.kind === 'topic-create' ? '保存到分类' : original.kind === 'topic-move' ? '原 Topic' : '原分类'}</span><strong>{target}</strong></p>}
      {original.kind === 'topic-move' ? <label>目标分类<select aria-label="目标分类" value={draft.destination} disabled={protectedDraft} onChange={event => setDraft({ ...draft, destination: event.target.value })}>
        <option value="">选择分类</option>{draft.destinations.map(value => <option key={value.categoryId} value={value.categoryId}>{value.title}</option>)}</select></label>
        : <label>名称<TextInput aria-label="分类或 Topic 名称" maxLength={120} value={draft.title} readOnly={protectedDraft} onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>}
      {needsDestination && <small>选择目标分类后可确认保存。</small>}
      {draft.issue && <MobileNotice kind="feedback" identity={[draft.issue]} className="mobile-topics-issue" role="status">{draft.issue}</MobileNotice>}
      {unknown && <button type="button" disabled={draft.checking} onClick={() => { void inspect() }}>{draft.checking ? '检查中…' : '检查操作结果'}</button>}
      {unknown && draft.checked && <button type="button" onClick={() => setDraft({ ...draft, phase: 'editing', checked: false, issue: '已采用检查结果；继续操作须明确确认保存。' })}>以检查结果为基准继续</button>}
      <div className="mobile-topic-organization__actions"><button type="button" onClick={close}>保留草稿并返回</button>
        {!settled && <button type="submit" disabled={busy || unknown || needsDestination}>{busy ? '保存中…' : '确认保存'}</button>}
        {settled && <button type="button" onClick={finish}>刷新目录并结束本次编辑</button>}
      </div>
    </form></div>}
  </details>
}
