import { NoticeDetails, NoticeDiagnostics } from '@agentmux/client-ui/components/Notice'
import type { AgentMuxAgentSession } from '@agentmux/core'
import type { MobileConversationClient } from './mobile-conversation-client'
import type { MobileConnection } from './use-hosted-conversation'
import type { MobileConversationMetadata } from './mobile-conversation-session'

/** Presentation of the existing Reader's facts; never another Session observer. */
export type MobileConversationStatus = {
  client: MobileConversationClient | null
  agentSessionId: string | null
  session: AgentMuxAgentSession | null
  metadata: MobileConversationMetadata
  readingIssue: string | null
  agentIssue: string | null
  connection: MobileConnection
  retryReading: ((afterActivation?: boolean) => Promise<void>) | null
  refresh(afterActivation?: boolean): Promise<unknown>
}
export function mobileConversationStatusLabel(status: MobileConversationStatus | null) {
  if (!status) return null
  if (status.connection.state !== 'connected' || status.connection.issue) return 'Mac 连接需要查看'
  if (status.metadata.issue || status.metadata.state === 'unconfirmed') return '对话信息待确认'
  if (status.readingIssue) return status.retryReading ? '对话记录读取需要重试' : '对话记录暂未更新'
  if (status.connection.updatesUnconfirmed) return '会话更新待确认'
  if (status.agentIssue) return 'Agent 有状态说明'
  if (status.metadata.state === 'retired') return '历史对话'
  if (status.metadata.state === 'deleted') return '对话记录已删除'
  return null
}
export function MobileConversationStatusDetails({ status, onConnection, returnToConversation }: {
  status: MobileConversationStatus; onConnection(): void; returnToConversation?(): void
}) {
  const historical = status.metadata.state === 'retired'
  const { connection, agentSessionId } = status
  const diagnostic = connection.diagnostic ?? connection.issue
  const identity = agentSessionId ?? ''
  const retryReading = status.retryReading
  const read = (action: (afterActivation?: boolean) => Promise<unknown>) => {
    void action(Boolean(returnToConversation))
    returnToConversation?.()
  }
  const readLabel = status.readingIssue ? '读取当前记录' : '重新读取对话'
  return <section className="mobile-session-diagnostic" data-conversation-status={status.metadata.state}>
    <h3>{historical ? '历史对话' : status.metadata.state === 'deleted' ? '对话记录已删除' : '对话状态'}</h3>
    {historical ? <p>这段对话已转入历史，内容仍可阅读。对话身份和当前草稿仍保留。</p>
      : status.metadata.state === 'deleted' ? <p>这段记录已删除。本设备保留的草稿和请求仍可查看。</p>
      : status.metadata.state === 'loading' ? <p>正在读取对话信息。</p>
      : status.metadata.state === 'unconfirmed' ? <p>暂时读不到对话信息。草稿会保留，可重新核对这段对话。</p> : null}
    {diagnostic || connection.state !== 'connected' || connection.updatesUnconfirmed ? <div className="mobile-session-diagnostic__source"><h4>Mac 连接</h4>
      <p>{connection.state !== 'connected' ? connection.message : connection.updatesUnconfirmed
        ? '会话更新待确认。对话和草稿会保留。' : 'Mac 已连接，部分信息待确认。对话和草稿会保留。'}</p>
      <button type="button" className="mobile-text-button" onClick={onConnection}>查看连接</button>
      {diagnostic && <NoticeDiagnostics scrollOnOpen={false} summary="连接详情" text={diagnostic} identity={connection.state} copyLabel="复制连接诊断" />}
    </div> : null}
    {status.readingIssue ? <div className="mobile-session-diagnostic__source"><h4>对话记录</h4><p>暂时未能更新记录，已读内容会保留。</p>
      {retryReading && <button type="button" className="mobile-text-button" onClick={() => read(retryReading)}>{returnToConversation ? '返回并重试原读取' : '重试原读取'}</button>}
      <NoticeDiagnostics scrollOnOpen={false} summary="读取详情" text={status.readingIssue} identity={identity} copyLabel="复制对话读取诊断" />
    </div> : null}
    {status.agentIssue ? <div className="mobile-session-diagnostic__source"><h4>Agent 最近报告</h4><p>{status.agentIssue}</p></div> : null}
    <button type="button" className="mobile-text-button" onClick={() => read(status.refresh)}>{returnToConversation ? `返回并${readLabel}` : readLabel}</button>
    {status.metadata.issue && <NoticeDiagnostics scrollOnOpen={false} className="mobile-session-diagnostic__source" summary="对话信息详情"
      text={status.metadata.issue} identity={identity} copyLabel="复制对话信息诊断" />}
    <NoticeDetails scrollOnOpen={false} summary="对话身份"><code>{status.agentSessionId}</code></NoticeDetails>
  </section>
}
