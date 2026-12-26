import { useEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { AutomationHookResultMap, ContextSource } from '@agentmux/core'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { api } from '../lib/api'
import { sourceKey } from '../lib/context-source'

type Props = { target: MotePreferencesTarget; receiptId: number } & (
  | { calendar: true; source?: never }
  | { calendar?: false; source: ContextSource }
)
type Request = { after?: number }
type Page = AutomationHookResultMap['automation.hits']

// Both owners key the reader by Home and receipt. Calendar history lacks a
// source, so keep the first confirmed source for all later pages of that receipt.
export function HookMatches({ target, receiptId, calendar, source }: Props) {
  const expected = useRef(source && sourceKey(source))
  const [request, setRequest] = useState<Request>()
  const [page, setPage] = useState<Page | null>()
  function read(next?: Request) {
    setPage(undefined)
    setRequest(next)
  }
  useEffect(() => {
    if (!request) return
    let current = true
    void api.automation.call('automation.hits', { target, receiptId, limit: 3, ...request }).then(value => {
      if (!current) return
      const key = sourceKey(value.source)
      if (value.receiptId !== receiptId || (expected.current && key !== expected.current)) return setPage(null)
      expected.current = key
      setPage(value)
    }).catch(() => { if (current) setPage(null) })
    return () => { current = false }
  }, [request])

  const status = calendar ? 'mote-calendar__period-empty' : undefined
  const action = (label: string, onClick: () => void, expanded?: boolean) => calendar
    ? <button type="button" className="mote-calendar__reader-action" aria-expanded={expanded} onClick={onClick}>{label}</button>
    : <Button aria-label={label + ' for receipt ' + receiptId} aria-expanded={expanded} onClick={onClick}>{label}</Button>
  const paging = page && <>
    {page.next !== null && action('Next matches', () => read({ after: page.next! }))}
    {request?.after !== undefined && action('First matches', () => read({}))}
  </>
  return <>
    {action(request ? 'Hide matches' : 'Show matches', () => read(request ? undefined : {}), !!request)}
    {request && (page === null ? <>
      <p className={status} role="status">Couldn’t check matching messages.</p>
      {action('Retry matches', () => read({ ...request }))}
    </> : !page ? <p className={status} role="status">Checking matches…</p> : <>
      {!page.items.length && <p className={status}>No matches available.</p>}
      {page.items.map(item => <p key={item.sequence} className={calendar ? 'mote-calendar__original-input' : undefined}>
        <small>#{item.sequence}</small>{' '}
        <bdi>{item.issue || (item.state === 'unavailable' ? 'Unavailable' :
          item.preview ? item.preview + (item.truncated ? '…' : '') : 'No text preview')}</bdi>
      </p>)}
      {calendar ? paging : <div className="context-actions">{paging}</div>}
    </>)}
  </>
}
