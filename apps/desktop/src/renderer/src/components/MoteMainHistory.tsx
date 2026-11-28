import { useLayoutEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Button } from '@agentmux/client-ui/components/Button'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { MoteConversationHistory, moteConversationHistoryRows, motePreviousMainSource, type MoteConversationHistorySource } from '@agentmux/client-ui/components/MoteConversationStart'
import { useMoteDialogue } from '@agentmux/client-ui/use-mote-dialogue'
import { api } from '../lib/api'
import { useAppStore } from '../store'
import { useMoteDialogueView } from '../lib/mote-dialogue-view'
import { sessionPresentationById } from '../lib/session-presentation'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import { DesktopMotePeriodConversation, MoteSessionConversation } from './MoteSessionConversation'

const mainOnly = { kind: 'main' } as const

export function MoteMainHistory({ name, initialSource, invoker, onClose }: {
  name: string; initialSource?: MoteConversationHistorySource | undefined; invoker: HTMLElement; onClose(): void
}) {
  const [source, setSource] = useState(initialSource)
  const [original, setOriginal] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const dialogue = useMoteDialogueView()
  const target = dialogue?.target ?? undefined
  // Use a main-only cursor. Work-events pages must never consume history's position.
  const history = useMoteDialogue(api.moteDialogue.read, target, !source, dialogue?.page?.main.roleRevision ?? undefined, mainOnly)
  const roleRevision = history.unavailable || history.page?.main.status !== 'ready' ? null : history.page.main.roleRevision
  const links = history.page?.links ?? []
  const rows = moteConversationHistoryRows(links, roleRevision)
  const previous = motePreviousMainSource(links, roleRevision)
  const [originalName, ...labels] = useAppStore(useShallow(state => {
    const sessions = sessionPresentationById(state.sessions)
    const originalSession = source && sessions.get(source.reference.sessionId)
    const originalName = originalSession?.kind === 'agent' && originalSession.control.hostId === source?.reference.hostId
      ? originalSession.label : 'Agent'
    const labels = rows.map(({ source: rowSource }) => {
      const session = sessions.get(rowSource.reference.sessionId)
      return session?.kind === 'agent' && session.control.hostId === rowSource.reference.hostId ? session.label : undefined
    })
    return [originalName, ...labels] as const
  }))
  const items = rows.map(({ item, source }, index) => source === previous
    ? { ...item, title: '上一轮', author: labels[index] }
    : { ...item, title: labels[index] || item.title })
    .sort((a, b) => Number(Boolean(b.current)) - Number(Boolean(a.current)))
  const issue = !target ? '主对话历史的来源尚未确认。' : history.issue
  useLayoutEffect(() => { heading.current?.focus({ preventScroll: true }) }, [source, original])
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <DocumentOverlayPortal component={Dialog.Portal}>
      <Dialog.Overlay className="dialog-scrim mote-main-history__scrim" />
      <Dialog.Content className="dialog-surface mote-main-history" aria-describedby={undefined}
        onOpenAutoFocus={event => { event.preventDefault(); heading.current?.focus({ preventScroll: true }) }}
        onCloseAutoFocus={event => { event.preventDefault(); if (invoker.isConnected) invoker.focus({ preventScroll: true }) }}>
        <header className="mote-main-history__header">
          <Dialog.Title ref={heading} tabIndex={-1} className="mote-main-history__title"><SemanticIcon name="object.history" size={16} aria-hidden="true" />{source ? '此前的主对话' : '主对话历史'}</Dialog.Title>
          <Dialog.Close className="icon-button" aria-label="关闭主对话历史" title="关闭主对话历史"><SemanticIcon name="action.close" size={16} aria-hidden="true" /></Dialog.Close>
        </header>
        <div className="mote-main-history__body" hidden={Boolean(source)}>
          <MoteConversationHistory heading={null} items={items} reading={history.loading || Boolean(target && !history.page && !issue)}
            onOpen={item => { if (item.current) onClose(); else setSource(rows.find(row => row.item.id === item.id)?.source) }}
            onMore={history.page?.next ? () => { void history.older() } : undefined}
            issue={issue ? <p role="status">{issue} {target ? <Button type="button" onClick={history.refresh}>重新读取</Button> : null}</p> :
              history.page && !items.length && !history.loading ? <p>还没有可读的主对话历史。</p> : null} />
        </div>
        {source ? <div className="mote-main-history__body" data-mote-history-reader data-original-reading={original || undefined}>
          <div className="mote-main-history__reader-actions">
            <Button type="button" onClick={() => { if (original) setOriginal(false); else setSource(undefined) }}>
              <SemanticIcon name="navigation.back" size={14} aria-hidden="true" />{original ? '返回这段历史' : '返回历史列表'}</Button>
            <Button type="button" onClick={onClose}>返回当前主对话</Button>
          </div>
          {original ? <MoteSessionConversation hostId={source.reference.hostId} agentSessionId={source.reference.sessionId} identity="mote-main-history" active originalSessionName={originalName} />
            : <DesktopMotePeriodConversation source={source} visible name={name} onOpenOriginal={() => setOriginal(true)} />}
        </div> : null}
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}
