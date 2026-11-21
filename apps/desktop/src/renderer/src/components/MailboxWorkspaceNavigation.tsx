import { Tabs } from '@agentmux/client-ui/components/Tabs'
import type { Ref } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { MailboxNavigation } from './MailboxNavigation'

const InputIcon = semanticIconComponent('object.mail')
const AgentIcon = semanticIconComponent('object.inbox')
const NoticeIcon = semanticIconComponent('object.notifications')
export type MailboxFolder = 'inbox' | 'outbox' | 'user' | 'system' | 'progress' | 'collaboration'
export type MailboxDirection = 'inbox' | 'outbox'
export const isMailboxDirection = (folder: MailboxFolder): folder is MailboxDirection =>
  folder === 'inbox' || folder === 'outbox'

/** Task navigation only. Original readers, receipts and automation keep their own owners. */
export function MailboxWorkspaceNavigation({ id, folder, agentFolder, onSelect, unread, pending, notices, active }: {
  id: string; folder: MailboxFolder; agentFolder: MailboxDirection; onSelect(folder: MailboxFolder): void
  unread: number; pending: number; notices: number; active: boolean
}) {
  return <MailboxNavigation id={id} active={active} selected={isMailboxDirection(folder) ? 'agents' : folder === 'system' ? 'system' : 'user'}
      onSelect={key => onSelect(key === 'agents' ? agentFolder : key)} items={[
        { key: 'user', label: 'Inputs', description: `Inputs: ${pending} pending`, icon: <InputIcon size={14} />, count: pending },
        { key: 'agents', label: 'Agent messages', description: `Agent messages: ${unread} unread in loaded messages`, icon: <AgentIcon size={14} />, count: unread },
        { key: 'system', label: 'Notices', description: `Notices: ${notices} need attention`, icon: <NoticeIcon size={14} />, count: notices }
      ]} />
}

const NextIcon = semanticIconComponent('navigation.next')
const RefreshIcon = semanticIconComponent('action.refresh')
const directions = [{ value: 'inbox', label: 'Received' }, { value: 'outbox', label: 'Sent' }] as const

export function MailboxDirectionBar({ id, direction, onSelect, collaboration, collaborationEntry, refresh }: {
  id: string
  direction: MailboxDirection
  onSelect(direction: MailboxDirection): void
  collaboration: (() => void) | undefined
  collaborationEntry: Ref<HTMLButtonElement>
  refresh: { loading: boolean; run(): void } | undefined
}) {
  const refreshLabel = direction === 'inbox' ? 'Refresh received messages' : 'Refresh sent messages'
  return <div className="composer-mailbox__direction-bar">
    <Tabs className="composer-mailbox__directions" aria-label="Agent message folders" value={direction} onValueChange={onSelect}
      options={directions.map(({ value, label }) => ({
        value, label, panelId: `${id}-${value}`,
        button: { id: `${id}-${value}-tab`, 'aria-label': `${label} Agent messages` }
      }))} />
    <div className="composer-mailbox__direction-actions">
      {collaboration ? <button ref={collaborationEntry} type="button" className="composer-tool composer-mailbox__collaboration-entry"
        id={`${id}-collaboration-entry`} aria-controls={`${id}-collaboration`} onClick={collaboration}>
        Collaboration <NextIcon size={13} aria-hidden="true" />
      </button> : null}
      {refresh ? <button type="button" className="composer-tool composer-mailbox__direction-refresh"
        aria-label={refreshLabel} title={refreshLabel} disabled={refresh.loading} onClick={refresh.run}>
        <RefreshIcon size={14} aria-hidden="true" />
      </button> : null}
    </div>
  </div>
}
