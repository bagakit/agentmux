import { useEffect, useState } from 'react'
import { mintObjectId } from '@agentmux/core/object-id'
import { MOTE_GROUP_REPLY_MODES, type MoteGroupPolicy, type MoteGroupPolicyInput, type MoteGroupReplyMode } from '@agentmux/core/mote-chat'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ConnectionHostingTarget } from '../../../shared/contracts'
import { api } from '../lib/api'

const labels: Record<MoteGroupReplyMode, string> = { all: '每条都回复', relevant: '按需回复', mention: '仅 @ 时回复', adaptive: '自适应' }

export function MoteGroupReplySettings({ scope, hostingTarget, active }: { scope: Omit<MoteGroupPolicyInput, 'save'>; hostingTarget: ConnectionHostingTarget; active: boolean }) {
  const [confirmed, setConfirmed] = useState<MoteGroupPolicy | null>(null)
  const [draft, setDraft] = useState<MoteGroupReplyMode | null>(null)
  const [pending, setPending] = useState<MoteGroupPolicyInput['save']>()
  const [busy, setBusy] = useState(false), [issue, setIssue] = useState('')
  const [saved, setSaved] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const sourceKey = JSON.stringify(scope)
  useEffect(() => {
    if (!active) return
    let current = true
    void api.moteChat.call('space.mote.chat.group-policy', scope, hostingTarget).then(policy => {
      if (!current) return
      setConfirmed(previous => (previous?.revision ?? 0) > (policy.revision ?? 0) ? previous : policy); setIssue('')
      setPending(saved => saved?.operationId === policy.operationId ? undefined : saved)
    }, error => { if (current) setIssue(presentError(error)) })
    return () => { current = false }
  }, [active, sourceKey, hostingTarget, refresh])

  async function save() {
    if (!confirmed || !draft && !pending || busy) return
    const original = pending ?? { operationId: mintObjectId(), expectedRevision: confirmed.revision, mode: draft! }
    setPending(original); setBusy(true); setIssue(''); setSaved(false)
    try {
      const result = await api.moteChat.call('space.mote.chat.group-policy', { ...scope, save: original }, hostingTarget)
      setConfirmed(result); setDraft(null); setPending(undefined); setSaved(true)
    } catch (error) {
      setIssue(presentError(error))
      if ((error as { code?: string })?.code === 'MOTE_CHAT_REVISION_CONFLICT') { setPending(undefined); setRefresh(value => value + 1) }
    } finally { setBusy(false) }
  }
  const mode = pending?.mode ?? draft ?? confirmed?.mode
  return <div className="mote-group-reply-settings" data-mote-group-reply-policy={scope.externalConversationId}>
    <label><span>回复方式</span><NativeSelect value={mode ?? ''} disabled={!confirmed || busy || !!pending} onChange={event => { setDraft(event.target.value as MoteGroupReplyMode); setSaved(false) }}>
      {!mode ? <option value="">尚未确认</option> : null}
      {MOTE_GROUP_REPLY_MODES.map(value => <option value={value} key={value}>{labels[value]}</option>)}
    </NativeSelect></label>
    {(pending || draft && draft !== confirmed?.mode) ? <Button type="button" disabled={busy} onClick={() => void save()}>{busy ? '保存中' : pending ? '重试原保存' : '保存回复方式'}</Button> : null}
    {saved ? <small role="status">已保存</small> : null}
    {issue ? <div role="status">{issue}<Button type="button" onClick={() => setRefresh(value => value + 1)}>读取当前方式</Button></div> : null}
    {mode === 'adaptive' ? <small>一位成员和机器人时每条都回复，其他情况仅响应 @。</small> : null}
    {mode && mode !== 'mention' ? <small>普通消息需由平台投递给机器人。请确认机器人可接收本群全部消息。</small> : null}
  </div>
}
