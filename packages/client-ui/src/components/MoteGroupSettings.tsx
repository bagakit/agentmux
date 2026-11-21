import { useRef, useState, type ReactNode } from 'react'
import type { AgentMuxRpcParams, AgentMuxRpcResult } from '@agentmux/core'
import { mintObjectId } from '@agentmux/core/object-id'
import type { MoteGroupMember, MoteGroupSummary } from '@agentmux/core/mote/group'
import { sameMotePreferencesTarget, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { Button } from './Button.js'
import { Notice } from './Notice.js'
import { SemanticIcon } from '../theme/semantic-icon.js'
import type { MoteGroupCall, MoteGroupCandidate } from './MoteGroupConversation.js'

export type RenderMoteGroupAvatar = (moteId: string, name: string, target?: MotePreferencesTarget) => ReactNode
type GroupFace = Pick<MoteGroupMember, 'moteId' | 'name'> & Partial<Pick<MoteGroupMember, 'target'>>

export function MoteChatAvatar({ name, size, children }: { name: string; size?: 'small' | 'medium' | undefined; children?: ReactNode }) {
  return <span className="mote-group__avatar" data-size={size} data-initial={children == null ? Array.from(name.trim())[0] ?? '·' : undefined} aria-hidden="true">
    {children}
  </span>
}

export function MoteGroupMemberAvatar({ member, render, size }: {
  member: GroupFace; render?: RenderMoteGroupAvatar | undefined; size?: 'small' | 'medium'
}) {
  return <MoteChatAvatar name={member.name} size={size}>{render?.(member.moteId, member.name, member.target)}</MoteChatAvatar>
}

export function MoteGroupAvatar({ memberIds, members, renderMoteAvatar }: {
  memberIds: readonly string[]
  members: readonly GroupFace[]
  renderMoteAvatar?: RenderMoteGroupAvatar | undefined
}) {
  const faces = memberIds.flatMap(id => {
    const member = members.find(item => item.moteId === id)
    return member ? [member] : []
  }).slice(0, 4)
  return <span className="mote-group-avatar" data-faces={faces.length} aria-hidden="true">
    {faces.length ? faces.map(member => <MoteGroupMemberAvatar key={member.moteId} member={member} render={renderMoteAvatar} />)
      : <SemanticIcon name="object.team" size={20} />}
  </span>
}

export type MoteGroupSettingsValue = {
  avatarMoteIds: string[]
  announcement: string
  topic: MotePreferencesTarget | null
}

export function MoteGroupSettingsFields({ value, members, topicCandidates, renderMoteAvatar, disabled, onChange }: {
  value: MoteGroupSettingsValue
  members: readonly GroupFace[]
  topicCandidates: readonly MoteGroupCandidate[]
  renderMoteAvatar?: RenderMoteGroupAvatar | undefined
  disabled?: boolean
  onChange(value: MoteGroupSettingsValue): void
}) {
  const unavailableTopic = value.topic && !topicCandidates.some(candidate => candidate.target.spaceId === value.topic?.spaceId)
  return <div className="mote-group-settings__fields">
    {members.length > 0 ? <fieldset disabled={disabled}><legend>群头像</legend>
      <p className="mote-group-settings__field-hint">选择 1–4 位成员，或保留默认群标记。</p>
      <div className="mote-group-settings__faces">
        <MoteGroupAvatar memberIds={value.avatarMoteIds} members={members} renderMoteAvatar={renderMoteAvatar} />
        <div className="mote-group-settings__picks" role="group" aria-label="构成群头像的 Mote">
          {members.map(member => {
            const chosen = value.avatarMoteIds.includes(member.moteId)
            return <button className="mote-group-settings__face-pick" type="button" key={member.moteId} aria-pressed={chosen}
              disabled={!chosen && value.avatarMoteIds.length === 4} onClick={() => onChange({ ...value, avatarMoteIds:
                chosen ? value.avatarMoteIds.filter(id => id !== member.moteId) : [...value.avatarMoteIds, member.moteId] })}>
              <MoteGroupMemberAvatar member={member} render={renderMoteAvatar} size="small" /><span>{member.name}</span>
            </button>
          })}
        </div>
      </div>
    </fieldset> : null}
    <label className="mote-group__field">
      <span className="mote-group-settings__field-title">群公告</span>
      <span className="mote-group-settings__field-hint">向成员说明这个群的用途与约定。</span>
      <textarea value={value.announcement} rows={3} maxLength={4096} disabled={disabled}
        placeholder="告诉新成员这个群要做什么" onChange={event => onChange({ ...value, announcement: event.target.value })} />
    </label>
    <label className="mote-group__field">
      <span className="mote-group-settings__field-title">群文件</span>
      <span className="mote-group-settings__field-hint">绑定一个已有 Topic，作为群文件入口。</span>
      <select value={value.topic?.spaceId ?? ''} disabled={disabled}
        onChange={event => onChange({ ...value, topic: topicCandidates.find(candidate => candidate.target.spaceId === event.target.value)?.target ?? null })}>
        <option value="">未绑定 Topic</option>
        {unavailableTopic ? <option value={value.topic!.spaceId}>已绑定的 Topic · 等待原来源</option> : null}
        {topicCandidates.map(candidate => <option key={candidate.target.spaceId} value={candidate.target.spaceId}>{candidate.name}</option>)}
      </select>
    </label>
  </div>
}

type SettingsMethod = 'space.mote.group.update' | 'space.mote.group.members.add' | 'space.mote.group.members.remove'
type Pending = { [M in SettingsMethod]: { method: M; input: AgentMuxRpcParams<M> } }[SettingsMethod]
type SettingsEdit = { revision: number; baseline: MoteGroupSettingsValue; value: MoteGroupSettingsValue }

function changedSettings({ baseline, value }: SettingsEdit): Partial<MoteGroupSettingsValue> {
  const { topic } = value
  const sameTopic = topic && baseline.topic ? sameMotePreferencesTarget(topic, baseline.topic) : topic === baseline.topic
  return {
    ...(JSON.stringify(value.avatarMoteIds) === JSON.stringify(baseline.avatarMoteIds) ? {} : { avatarMoteIds: value.avatarMoteIds }),
    ...(value.announcement.trim() === baseline.announcement ? {} : { announcement: value.announcement }),
    ...(sameTopic ? {} : { topic }),
  }
}
const activeMember = (member: MoteGroupMember) => member.state === 'active'
const invitationLabel = { pending: '入群通知待送', accepted: '已收到入群通知', failed: '入群通知未送达', unknown: '入群通知待核对' } as const
function memberStatus(member: MoteGroupMember) {
  if (member.state === 'left') return '已退群'
  if (member.state === 'removed') return '已移出'
  if (member.invitation) return invitationLabel[member.invitation.status]
  return member.thread ? '查看群内会话' : '尚未参与发言'
}

export function MoteGroupDetails({ group, candidates, topicCandidates, call, onReload, onUpdated, onPerspective, renderMoteAvatar }: {
  group: MoteGroupSummary
  candidates: readonly MoteGroupCandidate[]
  topicCandidates: readonly MoteGroupCandidate[]
  call: MoteGroupCall
  onReload(): void
  onUpdated(group: MoteGroupSummary): void
  onPerspective(moteId: string): void
  renderMoteAvatar?: RenderMoteGroupAvatar | undefined
}) {
  const [page, setPage] = useState<'members' | 'settings'>('members')
  const [invite, setInvite] = useState<string[]>([])
  const [edit, setEdit] = useState<SettingsEdit | null>(null)
  const [conflictRevision, setConflictRevision] = useState<number | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const [error, setError] = useState<string | null>(null)
  const inFlight = useRef(false)
  const [busy, setBusy] = useState(false)
  const active = group.members.filter(activeMember)
  const available = candidates.filter(candidate => !active.some(member => member.moteId === candidate.target.spaceId))
  const selectedInvitees = available.filter(candidate => invite.includes(candidate.target.spaceId))
  const ready = Boolean(group.revision)
  const current = { avatarMoteIds: group.avatarMoteIds ?? [], announcement: group.announcement?.body ?? '', topic: group.topic ?? null }
  const staleEdit = edit !== null && edit.revision !== group.revision
  const awaitingRevision = conflictRevision !== null && group.revision <= conflictRevision
  const changing = pending !== null || awaitingRevision

  async function submit(action: Pending) {
    if (inFlight.current) return
    setPending(action)
    setError(null)
    setConflictRevision(null)
    inFlight.current = true
    setBusy(true)
    try {
      const result = await call(action.method, action.input) as AgentMuxRpcResult<'space.mote.group.update'>
      onUpdated(result.group)
      setPending(null)
      if (action.method === 'space.mote.group.members.add') setInvite([])
      if (action.method === 'space.mote.group.update' && action.input.adminMoteIds === undefined) setEdit(null)
    } catch (issue) {
      if (issue instanceof Error && 'code' in issue && issue.code === 'MOTE_GROUP_REVISION_CONFLICT') {
        setPending(null)
        setConflictRevision(action.input.expectedRevision)
        onReload()
      } else setError(issue instanceof Error ? issue.message : String(issue))
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  const base = () => ({ groupId: group.id, expectedRevision: group.revision, operationId: mintObjectId() })
  return <section className="mote-group__members mote-group-settings" aria-label="群资料">
    {ready ? <nav className="mote-group__views" aria-label="群资料分区">
      <button type="button" aria-pressed={page === 'members'} onClick={() => setPage('members')}>成员</button>
      <button type="button" aria-pressed={page === 'settings'} onClick={() => setPage('settings')}>公告与设置</button>
    </nav> : null}
    <div className="mote-group-settings__body">
    {error && pending ? <Notice tone="warning" heading="原群操作待核对" messageRole="status" density="compact"
      actions={<Button onClick={() => void submit(pending)} disabled={busy}>核对原操作</Button>}>{error}</Notice> : null}
    {conflictRevision !== null && (page === 'members' || !staleEdit || awaitingRevision) ? <Notice tone="warning" density="compact" messageRole="status"
      actions={awaitingRevision ? <Button onClick={onReload}>重读群资料</Button> : null}>
      {awaitingRevision ? '群资料已更新，正在读取新版本。' : '已读取新版本，请按最新成员和群资料确认本次操作。'}
    </Notice> : null}
    {page === 'members' ? <>
      <div className="mote-group-settings__section-heading">
        <div><h3>群成员 <span>{active.length}</span></h3><p>选择成员查看群内会话</p></div>
      </div>
      <div className="mote-group-settings__members">{group.members.map(member => <div className="mote-group-settings__member" data-state={member.state} key={member.moteId}>
        <button className="mote-group-settings__member-identity" type="button" onClick={() => onPerspective(member.moteId)}>
          <MoteGroupMemberAvatar member={member} render={renderMoteAvatar} />
          <span className="mote-group-settings__member-copy">
            <span className="mote-group-settings__member-name"><strong>{member.name}</strong>
              {member.role === 'admin' ? <span className="mote-group-settings__member-role">管理员</span> : null}</span>
            <span className="mote-group-settings__member-status" title={member.invitation?.issue}
              aria-description={member.invitation ? invitationLabel[member.invitation.status] : undefined}>{memberStatus(member)}</span>
          </span>
        </button>
        {ready && activeMember(member) ? <div className="mote-group-settings__member-actions">
          <Button disabled={changing} onClick={() => {
            const adminMoteIds = active.filter(item => item.role === 'admin' && item.moteId !== member.moteId).map(item => item.moteId)
            if (member.role !== 'admin') adminMoteIds.push(member.moteId)
            void submit({ method: 'space.mote.group.update', input: { ...base(), adminMoteIds } })
          }}>{member.role === 'admin' ? '撤下管理员' : '设为管理员'}</Button>
          <Button className="mote-group-settings__remove" disabled={changing} onClick={() => void submit({ method: 'space.mote.group.members.remove',
            input: { ...base(), memberIds: [member.moteId] } })}>移出</Button>
        </div> : null}
      </div>)}</div>
      {ready && available.length > 0 ? <details className="mote-group-settings__invite">
        <summary><span>邀请 Mote</span><span className="mote-group-settings__invite-count">{available.length} 位可邀请</span></summary>
        <div className="mote-group-settings__invite-options">{available.map(candidate => {
          const selected = invite.includes(candidate.target.spaceId)
          return <label key={candidate.target.spaceId} data-selected={selected || undefined}>
            <input type="checkbox" disabled={changing} checked={selected} onChange={event => setInvite(
              event.target.checked ? [...invite, candidate.target.spaceId] : invite.filter(id => id !== candidate.target.spaceId))} />
            <MoteGroupMemberAvatar member={{ moteId: candidate.target.spaceId, name: candidate.name, target: candidate.target }} render={renderMoteAvatar} size="small" />
            <span>{candidate.name}</span>
          </label>
        })}</div>
        <div className="mote-group-settings__invite-footer">
          <span aria-live="polite">{selectedInvitees.length ? `已选 ${selectedInvitees.length} 位` : '选择要邀请的 Mote'}</span>
          <Button variant="primary" disabled={changing || !selectedInvitees.length} onClick={() => void submit({ method: 'space.mote.group.members.add',
            input: { ...base(), members: selectedInvitees.map(candidate => candidate.target) } })}>邀请成员</Button>
        </div>
      </details> : null}
    </> : <>
      {staleEdit && !changing ? <Notice tone="warning" density="compact" messageRole="status"
        actions={<Button onClick={() => {
          const changes = changedSettings(edit)
          if (changes.avatarMoteIds?.length) {
            const retained = changes.avatarMoteIds.filter(id => active.some(member => member.moteId === id))
            changes.avatarMoteIds = retained.length ? retained : current.avatarMoteIds
          }
          setEdit({ revision: group.revision, baseline: current, value: { ...current, ...changes } })
        }}>按新版本继续编辑</Button>}>
        群资料已更新。可以把当前修改带到新版本再确认。
      </Notice> : null}
      <MoteGroupSettingsFields value={edit?.value ?? current} members={active} topicCandidates={topicCandidates} renderMoteAvatar={renderMoteAvatar}
        disabled={changing} onChange={value => setEdit(previous => previous
          ? { ...previous, value } : { revision: group.revision, baseline: current, value })} />
      <Button className="mote-group-settings__save" variant="primary" disabled={!edit || changing || staleEdit} onClick={() => {
        if (!edit) return
        const { announcement, ...changes } = changedSettings(edit)
        if (announcement === undefined && !Object.keys(changes).length) { setEdit(null); return }
        void submit({ method: 'space.mote.group.update', input: { ...base(), expectedRevision: edit.revision, ...changes,
          ...(announcement === undefined ? {} : { announcement: announcement.trim() || null }) } })
      }}>保存群资料</Button>
    </>}
    </div>
  </section>
}
