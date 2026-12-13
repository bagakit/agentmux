import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { sameHandsonAgent, type MoteHandsonThread } from '@agentmux/core/mote-dialogue'
import { sameMotePreferencesTarget, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../lib/api'
import { copyMoteAddress } from '../lib/mote-address-copy'
import { workbenchSelectionCatalog } from '../lib/desktop-focus-navigation'
import { handsonEvent, handsonProjectLocations, preferredHandsonLocation } from '../lib/mote-handson'
import { MoteWorkfaceContext, type MoteWorkfaceScope } from '../lib/mote-workface'
import { agentSessionPresentationIndex, sessionPresentationById } from '../lib/session-presentation'
import { sameWorkbenchProjectionSelection, type WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { useAppStore } from '../store'
import { AutomationEntry, renderScheduleCopy } from './automation/AutomationEntry'
import { AgentSessionComposer } from './AgentSessionComposer'
import { LoadedConversationProseScope } from '../lib/loaded-conversation-prose'
import { handsonDraftKey, MoteHandsonCreation } from './MoteHandsonCreation'
import { MoteSessionConversation } from './MoteSessionConversation'
import { useLauncherState } from '../lib/launcher-state'
import { MoteThreadHeading, MoteThreadPicker } from './MoteThreadNavigation'
import '../styles/mote-handson.css'

type Selection = { eventId: string; token: string; operationId: string }

const threadStatus = { ready: '已关联', pending: '待检查', unconfirmed: '结果待确认', 'link-pending': '关联待确认', rejected: '未受理' } as const

/** Handson's original record remains usable separately from the Mote's Main and Dispatch. */
export function MoteHandsonThreads({ scope, target, active, requested, onOpenProject, onLeaveRequested }: {
  scope: MoteWorkfaceScope; target: MotePreferencesTarget; active: boolean; requested?: Selection | undefined
  onOpenProject(reference: WorkbenchProjectionSelection): boolean; onLeaveRequested(): void
}) {
  const [records, setRecords] = useState<MoteHandsonThread[]>([])
  const [next, setNext] = useState<number | null>(null)
  const [selection, setSelection] = useState<string | null>(null)
  const [listed, setListed] = useState(false)
  const [reading, setReading] = useState(false), [issue, setIssue] = useState('')
  const [continuing, setContinuing] = useState(false), [continuationIssue, setContinuationIssue] = useState('')
  const [create, setCreate] = useState(false)
  const savedRequest = useLauncherState(state => Boolean(state.drafts[handsonDraftKey(target)]?.moteHandson?.request))
  const invoker = useRef<HTMLButtonElement>(null), heading = useRef<HTMLHeadingElement>(null)
  const panel = useRef<HTMLElement>(null)
  const listReturn = useRef<{ row: HTMLButtonElement; scroll: number } | null>(null)
  const readGeneration = useRef(0), selectedFromLink = useRef<string | undefined>(undefined)
  const write = useRef<string | null>(null)
  const live = useRef(false)
  const spaces = useAppStore(state => workbenchSelectionCatalog(state).spaces)
  const projectNames = useMemo(() => new Map(spaces.filter(space => space.kind === 'folder').map(space => [space.spaceId, space.name])), [spaces])
  const selected = records.find(record => record.operationId === selection)
  const threads = records.filter(record => record.state !== 'rejected')
  useEffect(() => { live.current = true; return () => { live.current = false; ++readGeneration.current } }, [])

  function merge(fresh: MoteHandsonThread[]) {
    setRecords(previous => {
      const all = new Map(previous.map(record => [record.operationId, record]))
      for (const thread of fresh) {
        const prior = all.get(thread.operationId)
        if (prior?.state === 'ready' || prior?.state === 'rejected') continue
        if (prior?.agent && !thread.agent && (thread.state === 'pending' || thread.state === 'unconfirmed')) continue
        all.set(thread.operationId, thread)
      }
      return [...all.values()].sort((left, right) => right.sequence - left.sequence)
    })
  }

  async function read(options: { operationId?: string; before?: number } = {}) {
    const generation = ++readGeneration.current
    setReading(true); setIssue('')
    try {
      const result = await api.moteDialogue.handson.list({ target, limit: options.operationId ? 1 : 12, ...options })
      if (generation !== readGeneration.current) return
      if (result.threads.some(record => !sameMotePreferencesTarget(record.target, target) || options.operationId && record.operationId !== options.operationId))
        throw new Error('读取结果与原 Mote 或 Thread 不一致。已读记录仍保留。')
      merge(result.threads)
      if (!options.operationId) { setNext(result.next); setListed(true) }
      if (options.operationId && !result.threads.length) setIssue('这个 Handson Thread 暂未确认。可重读原请求。')
    } catch (error) { if (generation === readGeneration.current) setIssue(presentError(error)) }
    finally { if (generation === readGeneration.current) setReading(false) }
  }

  useEffect(() => {
    if (!active) return
    if (requested && selectedFromLink.current !== requested.token) {
      selectedFromLink.current = requested.token
      setSelection(requested.operationId); setContinuationIssue('')
      void read({ operationId: requested.operationId })
    } else if (!requested) void read()
    return () => { ++readGeneration.current }
  }, [active, requested?.token])
  useLayoutEffect(() => { if (active && selected && !requested) heading.current?.focus({ preventScroll: true }) }, [active, requested?.token, selected?.operationId])

  function record(thread: MoteHandsonThread) {
    merge([thread]); setSelection(thread.operationId); setCreate(false); setIssue(''); setContinuationIssue('')
  }
  async function continueOriginal(thread: MoteHandsonThread) {
    if (write.current) return
    write.current = thread.operationId; setContinuing(true); setContinuationIssue('')
    try {
      const updated = await api.moteDialogue.handson.open({ kind: 'continue', target, operationId: thread.operationId })
      if (!sameMotePreferencesTarget(updated.target, target) || updated.operationId !== thread.operationId)
        throw new Error('原操作尚未核对。已读记录与原工作面仍保留。')
      if (live.current) merge([updated])
      if (updated.agent) void useAppStore.getState().refreshSpatialState().catch(() => { /* Keep the already confirmed Thread even if layout is unavailable. */ })
    } catch (error) { if (live.current) setContinuationIssue(presentError(error)) }
    finally { write.current = null; if (live.current) setContinuing(false) }
  }

  function goBack() {
    setSelection(null); setIssue(''); setContinuationIssue('')
    if (requested) onLeaveRequested()
    else void read()
    requestAnimationFrame(() => {
      const entry = listReturn.current
      if (entry?.row.isConnected && panel.current) {
        panel.current.scrollTop = entry.scroll
        entry.row.focus({ preventScroll: true })
      } else invoker.current?.focus({ preventScroll: true })
    })
  }

  return <section ref={panel} className="mote-handson-threads" aria-label="Handson Threads">
    {selection ? <>
      <header className="mote-handson-threads__bar">
        <Button type="button" onClick={goBack}>返回 Handson 列表</Button>
        <MoteThreadPicker />
        {selected ? <Button type="button" onClick={() => void copyMoteAddress({ spaceId: target.spaceId, eventId: handsonEvent(selected.operationId) }, useAppStore.getState().reportError)}>复制链接</Button> : null}
      </header>
      {selected ? <article className="mote-handson-thread" data-mote-work-thread={handsonEvent(selected.operationId)}>
        {selected.state === 'rejected' ? <h3 ref={heading} tabIndex={-1}>{selected.title}</h3> : <HandsonThreadDetail key={selected.operationId} thread={selected} project={projectNames.get(selected.project.spaceId) ?? '原项目'}
          active={active} heading={heading} onOpenProject={onOpenProject} />}
        {selected.state !== 'ready' || selected.issue || issue || continuationIssue ? <div className="mote-handson-thread__service" role="status">
          <span>{continuationIssue || issue || (selected.state === 'rejected' ? '这次请求未受理。可以返回列表重新选择项目。'
            : selected.state === 'link-pending' ? '项目 Agent 已创建，首条任务已接收。确认后即可保存 Thread 关联。'
              : selected.agent ? '可以使用原会话。首条任务或 Thread 关联仍待确认。' : '创建结果待确认。检查状态只读取原请求，继续提交会沿用同一次请求。')}</span>
          {selected.state !== 'rejected' ? <div><Button type="button" disabled={reading} onClick={() => { setContinuationIssue(''); void read({ operationId: selected.operationId }) }}>检查状态</Button>
            {selected.state !== 'ready' ? <Button type="button" variant="primary" disabled={continuing} onClick={() => void continueOriginal(selected)}>{continuing ? '正在提交…' : selected.state === 'link-pending' ? '确认关联' : '继续原请求'}</Button> : null}</div> : null}
        </div> : null}
      </article> : <p className="mote-conversation__issue" role="status">{issue || '读取原 Handson Thread…'}{issue ? <Button type="button" onClick={() => void read({ operationId: selection })}>重读原 Thread</Button> : null}</p>}
    </> : null}
    <div className="mote-handson-threads__directory" hidden={selection !== null}>
      <MoteThreadHeading>
        <Button type="button" ref={invoker} onClick={() => setCreate(true)}>{savedRequest ? '查看原 Handson 请求' : '新建 Handson Thread'}</Button>
      </MoteThreadHeading>
      {issue ? <p className="mote-conversation__issue" role="status">{issue}<Button type="button" disabled={reading} onClick={() => void read()}>重读</Button></p> : null}
      {threads.length ? <ul className="mote-handson-threads__list">{threads.map(item => <li key={item.operationId}>
        <HandsonThreadRow thread={item} project={projectNames.get(item.project.spaceId) ?? '原项目'}
          onOpen={row => {
            listReturn.current = { row, scroll: panel.current?.scrollTop ?? 0 }
            setContinuationIssue(''); setSelection(item.operationId)
            if (panel.current) panel.current.scrollTop = 0
          }} />
      </li>)}</ul> : null}
      {!threads.length && !issue ? <div className="mote-handson-threads__empty" role="status">{listed ? <>
        <strong>还没有项目会话</strong><p>新建 Handson 后，Agent 在项目中执行，Mote 和项目都能打开同一原会话。</p>
      </> : '正在读取项目会话…'}</div> : null}
      {next !== null ? <Button type="button" disabled={reading} onClick={() => void read({ before: next })}>更多 Handson Threads</Button> : null}
    </div>
    {active && create ? <MoteHandsonCreation scope={scope} target={target} onClose={() => setCreate(false)} onRecord={record} returnFocus={invoker.current} /> : null}
  </section>
}

function HandsonThreadRow({ thread, project, onOpen }: { thread: MoteHandsonThread; project: string; onOpen(row: HTMLButtonElement): void }) {
  const agent = useAppStore(state => {
    const session = handsonSession(state, thread.agent)
    return session ? state.agentNames[session.id] ?? session.label : null
  })
  return <button type="button" className="mote-handson-thread-row" onClick={event => onOpen(event.currentTarget)}>
    <SemanticIcon name="object.folder" size={17} aria-hidden="true" />
    <span><strong>{thread.title}</strong><small>执行项目 · {project}{agent ? ` · ${agent}` : null}</small></span>
    <small>{threadStatus[thread.state]}</small><SemanticIcon name="navigation.forward" size={13} aria-hidden="true" />
  </button>
}

function handsonSession(state: ReturnType<typeof useAppStore.getState>, agent: MoteHandsonThread['agent']) {
  if (!agent) return null
  return agentSessionPresentationIndex(state.sessions).get(agent.agentSessionId)?.find(session =>
    sameHandsonAgent(session.control, agent)) ?? null
}

function HandsonThreadDetail({ thread, project, active, heading, onOpenProject }: {
  thread: MoteHandsonThread; project: string; active: boolean; heading: RefObject<HTMLHeadingElement | null>
  onOpenProject(reference: WorkbenchProjectionSelection): boolean
}) {
  const agent = thread.agent
  const catalog = useAppStore(workbenchSelectionCatalog)
  const knownSessionId = useAppStore(state => handsonSession(state, agent)?.id ?? null)
  const projection = useMemo(() => {
    if (!knownSessionId) return null
    const state = useAppStore.getState()
    const address = preferredHandsonLocation(thread, handsonProjectLocations(state, thread, catalog))
    const region = address && state.tabs[address.tabId]?.regions[address.regionId]
    const session = region?.kind === 'agent' ? sessionPresentationById(state.sessions).get(region.sessionId) : undefined
    return address && session?.kind === 'agent' ? { address, session } : null
  }, [thread, catalog, knownSessionId])
  const [locations, setLocations] = useState<WorkbenchProjectionSelection[] | null>(null)
  const [locating, setLocating] = useState(false), [issue, setIssue] = useState('')
  const life = useRef({}); useEffect(() => { life.current = {}; return () => { life.current = {} } }, [active])

  async function openProject(chosen?: WorkbenchProjectionSelection) {
    const store = useAppStore.getState(), before = store.workbenchSpaceSelection, surface = store.mainSurface, token = life.current
    let options = handsonProjectLocations(store, thread)
    setIssue('')
    if (!options.length) {
      setLocating(true)
      try { await store.refreshSpatialState(); options = handsonProjectLocations(useAppStore.getState(), thread) }
      catch (error) { if (token === life.current) setIssue(presentError(error)); return }
      finally { if (token === life.current) setLocating(false) }
    }
    const current = useAppStore.getState()
    if (token !== life.current) return
    if (current.mainSurface !== surface || current.workbenchSpaceSelection !== before) {
      setIssue('较新的导航已保留。再次点击可打开原项目位置。'); return
    }
    const exact = chosen ? options.find(option => sameWorkbenchProjectionSelection(option, chosen)) : preferredHandsonLocation(thread, options)
    if (exact && onOpenProject(exact)) { setLocations(null); return }
    if (!chosen && options.length > 1) { setLocations(options); return }
    setIssue('原项目位置尚未确认。这里继续保留原会话引用，可重新核对项目工作面。')
  }

  return <>
    <header className="mote-handson-thread__header">
      <div><span>Handson · {project}</span><h3 ref={heading} tabIndex={-1}>{thread.title}</h3></div>
      {projection && <AutomationEntry key={projection.session.id} session={projection.session} name={thread.title} />}
      {agent ? <Button type="button" disabled={locating} onClick={() => void openProject()}>{locating ? '核对项目位置…' : '在项目中打开'}</Button> : null}
    </header>
    {issue ? <p role="status" className="mote-conversation__issue">{issue}</p> : null}
    {locations ? <div className="mote-threads-panel__locations" role="group" aria-label="选择原项目窗口">
      {locations.map(reference => {
        const state = useAppStore.getState()
        const workspace = state.config?.workspaces.find(value => value.id === reference.displayWorkspaceId)
        const tab = catalog.tabs.find(value => value.tabId === reference.tabId)
        const groupNumber = (state.layouts[reference.displayWorkspaceId]?.groups.findIndex(group => group.id === reference.groupId) ?? -1) + 1
        const regionNumber = (tab?.regionIds.indexOf(reference.regionId) ?? -1) + 1
        const label = [workspace?.name ?? project, tab?.name, groupNumber > 0 && `分组 ${groupNumber}`, regionNumber > 0 && `区域 ${regionNumber}`].filter(Boolean).join(' · ')
        return <Button type="button" key={JSON.stringify(reference)} onClick={() => void openProject(reference)}>{label}</Button>
      })}
      <Button type="button" onClick={() => setLocations(null)}>取消</Button>
    </div> : null}
    <LoadedConversationProseScope>{agent ? <MoteSessionConversation hostId={agent.hostId} agentSessionId={agent.agentSessionId} identity={handsonEvent(thread.operationId)} active={active} inspectLoadedProse />
      : <p className="mote-conversation__muted">项目 Agent 尚未确认。</p>}
    {agent && projection ? <MoteWorkfaceContext.Provider value={null}>
      <AgentSessionComposer renderDraftAction={renderScheduleCopy} sessionId={projection.session.id} paneSession={agent} visible={active}
        mailboxOrigin={{ workspaceId: projection.address.displayWorkspaceId, tabGroupId: projection.address.groupId, tabId: projection.address.tabId, regionId: projection.address.regionId }} />
    </MoteWorkfaceContext.Provider> : null}</LoadedConversationProseScope>
  </>
}
