import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { MoteThreadPicker } from './MoteThreadNavigation'
import { FocusCreationBranch, focusCreationRowAttributes } from './FocusCreationBranch'
import type { FocusCreationRow } from '../lib/focus-agent-creations'
import '../styles/mote-conversation-browser.css'

const Back = semanticIconComponent('navigation.back')
const Conversation = semanticIconComponent('object.conversation')

export type MoteConversationChoice = {
  id: string
  title: string
  row: ReactNode
  description?: string | undefined
  actions?: ReactNode
  stackActions?: ReactNode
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
  const list = useRef<HTMLDivElement>(null)
  const splitAtLastMeasure = useRef(false)
  const listScroll = useRef<number | null>(null)
  const returnRow = useRef<HTMLButtonElement | null>(null)
  const pendingFocus = useRef<'list' | 'reader' | null>(null)
  const [split, setSplit] = useState(false), [detailOpen, setDetailOpen] = useState(false)
  const [selected, setSelected] = useState<{ id: string; explicit: boolean } | null>(null)
  const fallback = active && !listFirst ? choices[0]?.id ?? null : null
  const current = selected && (selected.explicit || !fallback || choices.some(choice => choice.id === selected.id)) ? selected.id : fallback
  const selectedChoice = choices.find(choice => choice.id === current)
  const retained = useRef(new Map<string, MoteConversationChoice>())
  const panes = new Map(retained.current)
  for (const choice of choices) {
    if (choice.id === current || panes.has(choice.id)) panes.set(choice.id, choice)
  }
  useLayoutEffect(() => { retained.current = panes }, [panes])
  useEffect(() => {
    if (active && current && selected?.id !== current) setSelected({ id: current, explicit: false })
  }, [active, selected?.id, current])
  useLayoutEffect(() => {
    const node = root.current
    if (!active || !node) return
    const minSplitWidth = listFirst ? 630 : 640
    const measure = () => {
      const width = node.getBoundingClientRect().width
      if (!width) return
      const nextSplit = width >= minSplitWidth
      if (nextSplit === splitAtLastMeasure.current) return
      const focused = node.ownerDocument.activeElement
      if (nextSplit && node.contains(focused) && focused?.hasAttribute('data-mote-reader-back')) pendingFocus.current = 'list'
      if (!nextSplit) {
        listScroll.current = list.current?.scrollTop ?? 0
        if (list.current?.contains(focused)) pendingFocus.current = 'reader'
      }
      splitAtLastMeasure.current = nextSplit
      setSplit(nextSplit)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [active, listFirst])
  const showList = split || !detailOpen
  const showDetail = split || detailOpen
  useLayoutEffect(() => {
    if (!active) return
    const focus = pendingFocus.current
    pendingFocus.current = null
    const node = list.current
    if (showList && node) {
      if (listScroll.current !== null) {
        node.scrollTop = listScroll.current
        listScroll.current = null
      }
      if (focus === 'list') {
        const original = node.contains(returnRow.current) ? returnRow.current
          : [...node.querySelectorAll<HTMLButtonElement>('[data-mote-conversation-choice]')]
            .find(button => button.dataset.moteConversationChoice === current)
        const destination = original ?? node
        destination.focus({ preventScroll: true })
      }
    }
    if (focus === 'reader' && !showList) {
      root.current?.querySelector<HTMLButtonElement>('.mote-conversation-browser__pane:not([hidden]) [data-mote-reader-back]')?.focus({ preventScroll: true })
    }
  }, [active, current, showList, split])

  function open(id: string, invoker: HTMLButtonElement) {
    returnRow.current = invoker
    if (!split) {
      listScroll.current = list.current?.scrollTop ?? 0
      pendingFocus.current = 'reader'
    }
    setSelected({ id, explicit: true })
    setDetailOpen(true)
  }
  function back() {
    pendingFocus.current = 'list'
    setDetailOpen(false)
  }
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
    <div className="mote-conversation-browser__list" ref={list} data-task-layout="list" hidden={!showList} role="region" tabIndex={-1} aria-label="对话列表">
      {heading}
      {listed.map(group => group.title ? <section className="mote-conversation-browser__group" key={group.id} aria-labelledby={`${detailId}-${group.id}`}>
        <h3 id={`${detailId}-${group.id}`}>{group.title}<small aria-label={`${group.count} 位成员`}>{group.count}</small></h3>
        {renderList(group)}
      </section> : <Fragment key={group.id}>{renderList(group)}</Fragment>)}
      {query && !listed.some(group => group.count) ? <p className="mote-cooperation__empty" role="status">没有匹配的成员。</p> : null}
      {(listFirst || !showDetail) && !choices.length && !query ? empty : null}
      {footer}
    </div>
    <div id={detailId} className="mote-conversation-browser__detail" role="region" aria-label="对话阅读" hidden={!showDetail}>
      {[...panes.values()].map(choice => <section key={choice.id}
        className="mote-conversation-browser__pane" data-mote-conversation-pane={choice.id} hidden={choice.id !== current}>
        <header className="mote-conversation-browser__heading">
          {!split ? <button type="button" className="icon-button" data-mote-reader-back aria-label="返回对话列表" title="返回对话列表" onClick={back}><Back size={16} /></button> : null}
          <strong title={choice.title}>{choice.title}</strong>
          {choice.actions}
          {!split ? choice.stackActions : null}
          {listFirst && !split ? <MoteThreadPicker /> : null}
        </header>
        <div className="mote-conversation-browser__reading">{!selectedChoice && choice.id === current ? <p role="status" className="mote-conversation__issue">原列表来源暂未确认，所选原对话保留。</p> : null}{choice.conversation(active && showDetail && choice.id === current)}</div>
      </section>)}
      {showDetail && !current && (listFirst
        ? choices.length > 0 && <p className="mote-conversation-browser__placeholder"><Conversation size={20} aria-hidden="true" />选择一条对话以阅读。</p>
        : empty)}
    </div>
  </div>
}
