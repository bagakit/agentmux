import { MobileNotice } from '../notices/MobileNotice'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { MobileConversationClient } from './mobile-conversation-client'
import { formatSessionAddress } from '@agentmux/core/sharing'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { ContentCopyButton } from '@agentmux/client-ui/components/ContentCopyButton'
import { NoticeDetails } from '@agentmux/client-ui/components/Notice'
import type { ClientUiPlatform } from '@agentmux/client-ui/platform'
import { getDeviceWorkface } from '../recovery/device-workface'
import { recoverMobileAgent, pendingMobileAgentRecovery, mobileAgentRecoveryBusy, subscribeMobileAgentRecovery } from './mobile-agent-recovery'
import { MobileAgentUsage } from './MobileAgentUsage'
import type { MobileAgentMenuTarget } from '../navigation/MobileAgentRow'
import { MobileAgentStatusDetails } from '../navigation/MobileAgentStatusDetails'

/** Explicit actions on the persistent Agent. Reading or reconnecting never submits a recovery. */
export function MobileAgentActions({ client, agentSessionId, connected, copyText, visible = true, beforeAction, statusSource }: {
  client: MobileConversationClient | null; agentSessionId: string; connected: boolean
  copyText: ClientUiPlatform['copyText']; visible?: boolean; beforeAction?(): boolean
  statusSource?: Pick<MobileAgentMenuTarget, 'presentation' | 'refreshStatus'> | undefined
}) {
  const [notice, setNoticeValue] = useState<{ message: string; technical: string; operationId: string | undefined } | null>(null)
  const [copyFeedback, setCopyFeedback] = useState<{ message: string; showLink: boolean } | null>(null)
  const setNotice = useCallback((message: string, technical = '', operationId?: string) => {
    setNoticeValue({ message, technical, operationId })
  }, [])
  const busy = useSyncExternalStore(useCallback(notify => subscribeMobileAgentRecovery(client, agentSessionId, notify), [client, agentSessionId]),
    useCallback(() => mobileAgentRecoveryBusy(client, agentSessionId), [client, agentSessionId]), () => false)
  const [, redraw] = useState(0)
  const current = useRef({ client, agentSessionId, visible, connected })
  current.current = { client, agentSessionId, visible, connected }
  const owner = getDeviceWorkface()
  const pending = pendingMobileAgentRecovery(client, agentSessionId)
  useEffect(() => () => { current.current.visible = false }, [])
  useEffect(() => { setNoticeValue(null); setCopyFeedback(null); redraw(value => value + 1) }, [client, agentSessionId])
  const link = formatSessionAddress(agentSessionId)
  async function copy() {
    const source = { client, agentSessionId }, recordId = owner.recordIdentity()
    const unchanged = () => current.current.visible && current.current.client === source.client && current.current.agentSessionId === source.agentSessionId && owner.recordIdentity() === recordId
    try { const copied = await copyText(link, () => {}); if (!unchanged()) return; if (!copied) throw new Error('浏览器未确认复制。'); setCopyFeedback({ message: '已复制 Agent 身份链接。', showLink: false }) }
    catch (error) { if (!unchanged()) return; setCopyFeedback({ message: `${error instanceof Error ? error.message : String(error)} 可以手动选取下方链接。`, showLink: true }) }
  }
  async function recover(mode: 'new' | 'inspect' | 'continue') {
    if (beforeAction && !beforeAction() || !client || !connected || !visible) return
    const original = { client, agentSessionId, visible }
    const unchanged = () => (!beforeAction || beforeAction()) && current.current.client === original.client &&
      current.current.agentSessionId === original.agentSessionId && current.current.visible === original.visible && current.current.connected
    try { await recoverMobileAgent({ client, agentSessionId, mode, isCurrent: unchanged, onNotice: setNotice }) }
    finally { if (current.current.client === client && current.current.agentSessionId === agentSessionId) { redraw(value => value + 1) } }
  }

  return <div className="mobile-agent-actions">
    <MobileAgentStatusDetails presentation={statusSource?.presentation?.agentSessionId === agentSessionId ? statusSource.presentation : undefined}
      onRefresh={statusSource?.refreshStatus ? () => {
        if (beforeAction && !beforeAction() || !current.current.visible || !current.current.connected || current.current.client !== client || current.current.agentSessionId !== agentSessionId) return false
        return statusSource.refreshStatus!()
      } : undefined} />
    {notice && <MobileNotice kind="feedback" owner={client}
      identity={[agentSessionId, notice.operationId, notice.message, notice.technical]}
      className="mobile-spatial-notice" role={undefined}>
      <p role="status">{notice.message}</p>
    </MobileNotice>}
    <div className="mobile-agent-actions__shortcuts">
      <button className="mobile-menu-row" aria-label="复制 Agent 身份链接" onClick={() => void copy()}><SemanticIcon name="action.copy" size={16} /><span>复制身份链接</span></button>
      <button className="mobile-menu-row" disabled={busy || !connected || !client} onClick={() => void recover(pending ? 'inspect' : 'new')}><SemanticIcon name="action.refresh" size={16} /><span>{busy ? '正在核对对话…' : pending ? '核对恢复结果' : '恢复 Agent'}</span></button>
    </div>
    {copyFeedback && <MobileNotice kind="feedback" owner={client}
      identity={[agentSessionId, copyFeedback.message]} className="mobile-spatial-notice">{copyFeedback.message}</MobileNotice>}
    {copyFeedback?.showLink && <input aria-label="Agent 身份链接" value={link} readOnly onFocus={event => event.target.select()} />}
    {pending && <button className="mobile-menu-row" disabled={busy || !connected || !client} onClick={() => void recover('continue')}><span>继续同一恢复操作</span></button>}
    {notice?.technical && <NoticeDetails className="mobile-agent-actions__result" summary="恢复技术信息">
      <p>{notice.technical}</p>
      {notice.operationId && <p>操作编号 <code>{notice.operationId}</code></p>}
      <ContentCopyButton text={notice.operationId ? `操作编号 ${notice.operationId}\n\n${notice.technical}` : notice.technical}
        identity={notice.operationId} label="复制恢复诊断" actionLabel="复制诊断" />
    </NoticeDetails>}
    <MobileAgentUsage client={client} agentSessionId={agentSessionId} connected={connected} beforeRead={beforeAction} />
  </div>
}
