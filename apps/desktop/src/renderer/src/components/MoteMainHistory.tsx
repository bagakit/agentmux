import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Button } from '@agentmux/client-ui/components/Button'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { MoteConversationHistory, moteConversationHistoryRows, moteConversationPeriodLabel, moteConversationTransitionLabel,
  motePreviousMainSource, type MoteConversationHistorySource } from '@agentmux/client-ui/components/MoteConversationStart'
import { useMoteDialogue } from '@agentmux/client-ui/use-mote-dialogue'
import { api } from '../lib/api'
import { useAppStore } from '../store'
import { useMoteDialogueView } from '../lib/mote-dialogue-view'
import { agentSessionPresentationIndex } from '../lib/session-presentation'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import { DesktopMotePeriodConversation, MoteSessionConversation } from './MoteSessionConversation'
import { FocusListLine } from './FocusListLine'
import { MoteConversationBrowser, type MoteConversationChoice } from './MoteConversationBrowser'
import { MoteThreadHeading, type MoteThreadCount } from './MoteThreadNavigation'

const mainOnly = { kind: 'main' } as const

function useMoteMainHistory(visible: boolean, retainedRole = false) {
  const dialogue = useMoteDialogueView()
  const target = dialogue?.target ?? undefined
  // Use a main-only cursor. Work-events pages must never consume history's position.
  const history = useMoteDialogue(api.moteDialogue.read, target, visible, dialogue?.page?.main.roleRevision ?? undefined, mainOnly)
  const roleRevision = history.page?.main.status === 'ready' && (!history.unavailable || retainedRole) ? history.page.main.roleRevision : null
  const links = history.page?.links
  const rows = useMemo(() => moteConversationHistoryRows(links ?? [], roleRevision), [links, roleRevision])
  const previous = useMemo(() => motePreviousMainSource(links ?? [], roleRevision), [links, roleRevision])
  return { history, rows, previous, roleRevision, target, issue: !target ? '主对话历史的来源尚未确认。' : history.issue }
}

function useMoteHistorySessionNames(sources: readonly MoteConversationHistorySource[], active = true) {
  const retained = useRef<(string | undefined)[]>([])
  return useAppStore(useShallow(state => {
    if (!active) return retained.current
    const index = agentSessionPresentationIndex(state.sessions)
    const labels = sources.map(({ reference }) => {
      const sessions = index.get(reference.sessionId)?.filter(session =>
        session.control.hostId === reference.hostId && session.control.agentSessionId === reference.sessionId)
      return sessions?.length === 1 ? sessions[0]?.label : undefined
    })
    retained.current = labels
    return labels
  }))
}

export function MoteMainHistory({ name, initialSource, invoker, onClose }: {
  name: string; initialSource?: MoteConversationHistorySource | undefined; invoker: HTMLElement; onClose(): void
}) {
  const [source, setSource] = useState(initialSource)
  const [original, setOriginal] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const { history, rows, previous, target, issue } = useMoteMainHistory(!source)
  const labels = useMoteHistorySessionNames(rows.map(row => row.source))
  const items = rows.map(({ item, source }, index) => source === previous
    ? { ...item, title: '上一轮', author: labels[index] }
    : { ...item, title: labels[index] || item.title })
    .sort((a, b) => Number(Boolean(b.current)) - Number(Boolean(a.current)))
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
          <MoteHistoricalReading source={source} name={name} active original={original} onOpenOriginal={() => setOriginal(true)} />
        </div> : null}
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}

/** Threads keeps the original Main tenures and opens the same bounded Reader as history. */
export function MoteRotationThreads({ name, active, onCount }: {
  name: string; active: boolean; onCount?: ((count: MoteThreadCount) => void) | undefined
}) {
  const { history, rows, roleRevision, target, issue } = useMoteMainHistory(active, true)
  const address = useRef(history.key)
  if (history.key) address.current = history.key
  const current = history.page?.main.current
  const ended = useMemo(() => rows.filter(({ item, source }) => {
    if (item.current) return false
    if (item.period) return item.period.end !== null
    // An old link can predate explicit handoffs. A changed legacy revision alone
    // cannot make a still-serving original Agent a past tenure.
    return roleRevision != null && (source.reference.hostId !== current?.hostId || source.reference.sessionId !== current?.sessionId)
  }), [rows, roleRevision, current])
  const labels = useMoteHistorySessionNames(ended.map(row => row.source), active)
  const confirmed = history.page?.sourceStatus === 'read', more = Boolean(history.page?.next)
  useEffect(() => {
    if (active) onCount?.({ value: confirmed ? ended.length : null, more, unavailable: Boolean(issue) })
  }, [active, confirmed, ended.length, issue, more, onCount])
  const choices: MoteConversationChoice[] = ended.map(({ item, source }, index) => {
    const title = labels[index] ?? '原主对话'
    const period = moteConversationPeriodLabel(item.period), reason = moteConversationTransitionLabel(item.period)
    const range = item.period?.range
    const unconfirmed = range?.kind !== 'bounded' || !range.through
    const description = [period, reason, item.sourceIssue ?? (unconfirmed ? '范围未确认' : undefined)].filter(Boolean).join(' · ')
    return { id: item.id, title, description,
      row: <span data-mote-period={item.id} data-mote-period-reason={item.period?.end?.kind}>
        <FocusListLine identity={<SemanticIcon name="object.history" size={16} />} title={title}
          supporting={<span className="focus-task-list__summary">{period}{unconfirmed ? ' · 范围未确认' : ''}</span>}
          trailing={<span>{reason}</span>} />
      </span>,
      conversation: (visible: boolean) => <RotationPeriod source={source} name={name} active={visible} /> }
  })
  return <MoteConversationBrowser key={address.current} choices={choices} active={active} listFirst heading={<MoteThreadHeading />}
    empty={confirmed && !issue && !history.loading ? <p className="mote-cooperation__empty">还没有已结束的主对话任期。</p> : null}
    footer={<>
      {history.loading || target && !history.page && !issue ? <p className="mote-conversation__muted" role="status">正在读取原主对话历史…</p> : null}
      {issue ? <p className="mote-conversation__issue" role="status">{issue} {target ? <Button type="button" onClick={history.refresh}>重新读取</Button> : null}</p> : null}
      {more ? <Button type="button" disabled={history.loading} onClick={() => void history.older()}>查看更早</Button> : null}
    </>} />
}

function RotationPeriod({ source, name, active }: { source: MoteConversationHistorySource; name: string; active: boolean }) {
  const [original, setOriginal] = useState(false)
  const reader = useRef<HTMLElement>(null), back = useRef<HTMLButtonElement>(null), invoke = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (original) back.current?.focus({ preventScroll: true })
    else invoke.current?.focus({ preventScroll: true })
  }, [original])
  return <section ref={reader} className="mote-rotation-reader" data-mote-history-reader data-original-reading={original || undefined}>
    {original ? <Button ref={back} type="button" onClick={() => setOriginal(false)}>返回这段历史</Button> : null}
    <MoteHistoricalReading source={source} name={name} active={active} original={original} onOpenOriginal={() => {
      const focused = reader.current?.ownerDocument.activeElement
      invoke.current = focused instanceof HTMLElement && reader.current?.contains(focused) ? focused : null
      setOriginal(true)
    }} />
  </section>
}

function MoteHistoricalReading({ source, name, active, original, onOpenOriginal }: {
  source: MoteConversationHistorySource; name: string; active: boolean; original: boolean; onOpenOriginal(): void
}) {
  const [originalName] = useMoteHistorySessionNames([source], active && original)
  return <>
    <div className="mote-history-reading-range" hidden={original}><DesktopMotePeriodConversation source={source} visible={active && !original} name={name} onOpenOriginal={onOpenOriginal} /></div>
    {original ? <MoteSessionConversation hostId={source.reference.hostId} agentSessionId={source.reference.sessionId}
      identity={JSON.stringify(['mote-main-history', source.identity, source.period?.id ?? source.roleRevision])} active={active} originalSessionName={originalName ?? 'Agent'} /> : null}
  </>
}
