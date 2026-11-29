import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { MoteThreadPicker } from './MoteThreadNavigation'
import { FocusCreationBranch, focusCreationRowAttributes } from './FocusCreationBranch'
import type { FocusCreationRow } from '../lib/focus-agent-creations'
import '../styles/mote-conversation-browser.css'

const Back = semanticIconComponent('navigation.back')

export type MoteConversationChoice = {
  id: string
  title: string
  row: ReactNode
  description?: string | undefined
  actions?: ReactNode
  conversation(active: boolean): ReactNode
}

export type MoteConversationGroup = {
  id: string
  title?: string | undefined
  count: number
  rows: readonly { choice: MoteConversationChoice; branch?: FocusCreationRow | undefined; onToggle?: (() => void) | undefined }[]
}

/** Presentation only. Each source owns its identity and original Reader. Visited
 * panes keep their reading position; only the visible pane observes its source. */
export function MoteConversationBrowser({ choices, active, heading, footer, empty, listFirst = false, query, directory }: {
  choices: readonly MoteConversationChoice[]; active: boolean; listFirst?: boolean; heading?: ReactNode; footer?: ReactNode; empty?: ReactNode; query?: string
  directory?: readonly MoteConversationGroup[]
}) {
  const root = useRef<HTMLDivElement>(null), detailId = useId()
  const [wide, setWide] = useState(false), [detailOpen, setDetailOpen] = useState(false)
  const [selected, setSelected] = useState<{ id: string; explicit: boolean } | null>(null), [visited, setVisited] = useState<Set<string>>(() => new Set())
  const fallback = active && !listFirst ? choices[0]?.id ?? null : null
  const current = selected && (selected.explicit || !fallback || choices.some(choice => choice.id === selected.id)) ? selected.id : fallback
  const retained = useRef<MoteConversationChoice | null>(null)
  const selectedChoice = choices.find(choice => choice.id === current)
  if (selectedChoice) retained.current = selectedChoice
  const panes = choices.filter(choice => choice.id === current || visited.has(choice.id))
  if (!selectedChoice && retained.current?.id === current) panes.push(retained.current)
  useEffect(() => {
    if (active && current && selected?.id !== current) setSelected({ id: current, explicit: false })
    if (current) setVisited(previous => previous.has(current) ? previous : new Set(previous).add(current))
  }, [active, selected?.id, current])
  useEffect(() => {
    const node = root.current
    if (!active || !node || listFirst) return
    const measure = () => setWide(node.getBoundingClientRect().width >= 640)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [active, listFirst])
  const split = wide && !listFirst
  const list = useRef<HTMLDivElement>(null)
  const previousScroll = useRef(0)
  const returnRow = useRef<HTMLButtonElement | null>(null)
  function open(id: string, invoker: HTMLButtonElement) {
    returnRow.current = invoker
    previousScroll.current = list.current?.scrollTop ?? 0
    setSelected({ id, explicit: true }); setVisited(previous => new Set(previous).add(id)); setDetailOpen(true)
    if (!split) requestAnimationFrame(() => root.current?.querySelector<HTMLButtonElement>('.mote-conversation-browser__pane:not([hidden]) [data-mote-reader-back]')?.focus({ preventScroll: true }))
  }
  function back() {
    setDetailOpen(false)
    requestAnimationFrame(() => {
      if (!list.current) return
      list.current.scrollTop = previousScroll.current
      const original = list.current.contains(returnRow.current) ? returnRow.current
        : [...list.current.querySelectorAll<HTMLButtonElement>('[data-mote-conversation-choice]')]
          .find(button => button.dataset.moteConversationChoice === current)
      ;(original ?? list.current).focus({ preventScroll: true })
    })
  }
  const showDetail = split || detailOpen
  const filtered = !directory && query ? choices.filter(choice => choice.title.toLocaleLowerCase().includes(query)) : choices
  const listed: readonly MoteConversationGroup[] = directory ?? [{ id: 'all', count: filtered.length, rows: filtered.map(choice => ({ choice })) }]
  function renderList({ rows }: MoteConversationGroup) {
    const hasTree = rows.some(({ branch }) => branch && (branch.depth || branch.childCount))
    return <ol className="focus-context-group__cards" data-focus-card-layout="list" data-focus-creation-tree={hasTree || undefined}>
      {rows.map(({ choice, branch, onToggle }) => <li key={choice.id} data-focus-card-key={choice.id} {...(directory ? focusCreationRowAttributes(branch) : {})}>
        <button type="button" className="mote-conversation-browser__choice focus-context focus-context--card focus-context--list" data-mote-conversation-choice={choice.id}
          aria-label={`阅读 ${choice.title}`} aria-description={choice.description} aria-current={choice.id === current ? 'page' : undefined}
          aria-controls={detailId} onClick={event => open(choice.id, event.currentTarget)}>{choice.row}</button>
        {branch ? <FocusCreationBranch branch={branch} name={choice.title} guides={hasTree} language="zh" onToggle={onToggle}
          onOpenRelated={(child, invoker) => open(child.id, invoker)} /> : null}
      </li>)}
    </ol>
  }
  return <div ref={root} className="mote-conversation-browser" data-layout={split ? 'split' : 'stack'} data-list-first={listFirst || undefined} data-detail-open={detailOpen || undefined}>
    <div className="mote-conversation-browser__list" ref={list} data-task-layout="list" hidden={!split && detailOpen} role="region" tabIndex={-1} aria-label="对话列表">
      {heading}
      {listed.map(group => group.title ? <section className="mote-conversation-browser__group" key={group.id} aria-labelledby={`${detailId}-${group.id}`}>
        <h3 id={`${detailId}-${group.id}`}>{group.title}<small aria-label={`${group.count} 位成员`}>{group.count}</small></h3>
        {renderList(group)}
      </section> : <Fragment key={group.id}>{renderList(group)}</Fragment>)}
      {query && !listed.some(group => group.count) ? <p className="mote-cooperation__empty" role="status">没有匹配的成员。</p> : null}
      {!showDetail && !choices.length && !query ? empty : null}
      {footer}
    </div>
    <div id={detailId} className="mote-conversation-browser__detail" hidden={!showDetail}>
      {panes.map(choice => <section key={choice.id}
        className="mote-conversation-browser__pane" data-mote-conversation-pane={choice.id} hidden={choice.id !== current}>
        <header className="mote-conversation-browser__heading">
          {!split ? <button type="button" className="icon-button" data-mote-reader-back aria-label="返回对话列表" title="返回对话列表" onClick={back}><Back size={16} /></button> : null}
          <strong title={choice.title}>{choice.title}</strong>{choice.actions}{listFirst ? <MoteThreadPicker label="分类" /> : null}
        </header>
        <div className="mote-conversation-browser__reading">{!selectedChoice && choice.id === current ? <p role="status" className="mote-conversation__issue">原列表来源暂未确认，所选原对话保留。</p> : null}{choice.conversation(active && showDetail && choice.id === current)}</div>
      </section>)}
      {showDetail && !panes.length ? empty : null}
    </div>
  </div>
}
