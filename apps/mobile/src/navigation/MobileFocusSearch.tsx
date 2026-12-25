import { useLayoutEffect, useRef, useState } from 'react'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { TextInput } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import type { AgentMuxSearchHistoryReference } from '@agentmux/core/search'
import type { FocusHistoryResult } from './mobile-focus-history'

type Props = {
  query: string; onChange(value: string): void
  client: AgentMuxHostedClient | null; runtimeId: string | undefined; connected: boolean; visible: boolean
  target(reference: AgentMuxSearchHistoryReference): { name: string; project?: string; open?(trigger?: HTMLButtonElement): void }
}

function HistoryRecord({ hit, session }: { hit: FocusHistoryResult['hits'][number]; session: ReturnType<Props['target']> }) {
  const [expanded, setExpanded] = useState(false)
  return <details onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary><strong>{session.name}</strong><SemanticIcon name="navigation.disclosure" size={13} />
      <small>{session.project && session.project + ' · '}{hit.reference.source === 'native' ? '原生记录' : '会话记录'}{hit.time && ' · ' + hit.time}</small>
      {(!expanded || !hit.text) && <span>{hit.excerpt}</span>}</summary>
    {expanded && hit.text && <pre>{hit.text}</pre>}
    {!session.open && <p>原会话位置待核对，可刷新目录后再试。</p>}
  </details>
}

export function MobileFocusSearch({ query, onChange, client, runtimeId, visible, connected, target }: Props) {
  const term = query.trim()
  const active = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<FocusHistoryResult>()
  const [issue, setIssue] = useState('')
  function stop() {
    active.current?.abort()
    active.current = null
    setBusy(false)
  }
  function close() {
    stop()
    setResult(undefined)
    setIssue('')
  }
  useLayoutEffect(() => {
    close()
    return () => active.current?.abort()
  }, [term, client, runtimeId])
  useLayoutEffect(() => { if (!visible || !connected) stop() }, [visible, connected])

  async function read(previous?: FocusHistoryResult) {
    if (!visible || !term || active.current) return
    if (!connected || !client?.forwardRpc || !runtimeId) {
      setIssue('暂时无法读取原连接的历史记录，仍可按名称查找。')
      return
    }
    const controller = new AbortController(), sameConnection = client.captureControlConnection?.()
    const current = () => !controller.signal.aborted && sameConnection?.() !== false && client.runtimeOwnerIdentity?.()?.runtimeId === runtimeId
    active.current = controller
    setBusy(true)
    setIssue('')
    try {
      const { readAgentMuxSearch, projectPage } = await import('./mobile-focus-history')
      if (!current()) throw new Error('连接已变化，请重新查找。')
      const page = await readAgentMuxSearch({ mode: 'history', query: term, limit: 12, scanLimit: 1600,
        ...(previous?.cursor ? { cursor: previous.cursor } : {}) },
        input => client.forwardRpc!('app.search', input, { signal: controller.signal }), { signal: controller.signal, current })
      if (!current()) throw new Error('连接已变化，请重新查找。')
      setResult(projectPage(page, previous))
    } catch (error) {
      if (!controller.signal.aborted) setIssue(presentError(error))
    } finally {
      if (active.current === controller) { active.current = null; setBusy(false) }
    }
  }

  return <>
    <form className="mobile-focus-search" role="search" onSubmit={event => { event.preventDefault(); void read() }}>
      <label className="mobile-spatial-search"><SemanticIcon name="action.search" size={16} />
        <TextInput value={query} onChange={event => onChange(event.target.value)} placeholder="查找 Agent 或工作空间" aria-label="查找" enterKeyHint="search" />
      </label>
      {busy ? <button key="cancel" type="button" className="mobile-text-button" onClick={stop}>取消</button>
        : <button key="search" type="submit" className="mobile-text-button" disabled={!term} aria-label="搜索会话正文">搜正文</button>}
    </form>
    {(result || busy || issue) && <section className="mobile-focus-history" aria-label="会话正文">
      <header><strong>正文</strong><span role="status">{busy ? '正在查找…' : issue ? '查询未完成'
        : result?.hits.length ? (result.trimmed ? '仅显示后 ' : '') + result.hits.length + ' 条'
          : result?.coverage.complete ? '未找到匹配记录' : '已查范围暂无匹配'}</span>
        <button type="button" className="mobile-text-button" aria-label="收起正文结果" onClick={close}>收起</button></header>
      {issue && <details><summary>查询详情 · 可重新搜正文</summary><p>{issue}</p></details>}
      {!!result?.coverage.unavailableCount && <details><summary>{result.coverage.unavailableCount} 个来源未能读取{result.coverage.unavailableCount > result.coverage.unavailable.length && ' · 显示最近 12 项'}</summary>
        {result.coverage.unavailable.map((item, index) => <p key={index}>{item.message} {item.recovery}</p>)}</details>}
      {result?.hits.map(hit => {
        const session = target(hit.reference)
        return <article key={hit.key}>
          <HistoryRecord hit={hit} session={session} />
          {session.open && <button type="button" className="mobile-text-button" aria-label={'打开对话 · ' + session.name}
            onClick={event => {
              if (!visible || client?.runtimeOwnerIdentity?.()?.runtimeId !== runtimeId) return
              const current = target(hit.reference)
              if (current.open) current.open(event.detail === 0 ? event.currentTarget : undefined)
              else setIssue('原会话位置已变化，请刷新目录后再试。')
            }}>打开</button>}
        </article>
      })}
      {result?.cursor && <button type="button" disabled={busy} className="mobile-text-button"
        onClick={() => void read(result)}>继续查找 · 还剩 {result.coverage.remainingSources} 个来源</button>}
    </section>}
  </>
}
