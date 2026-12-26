import type { HumanCheckStatus } from '@agentmux/core'

export function shortCheck(at: number, abbreviated = false) {
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return 'Unknown'
  const pair = (n: number) => String(n).padStart(2, '0')
  const time = pair(date.getHours()) + ':' + pair(date.getMinutes())
  if (date.toDateString() === new Date().toDateString()) return time + ':' + pair(date.getSeconds())
  return pair(date.getMonth() + 1) + '/' + pair(date.getDate()) + (abbreviated ? '' : ' ' + time)
}

const full = (at: number) => new Date(at).toLocaleString()

// The last successful automatic page can predate a retry or a manual import.
export function checkDetails(check: HumanCheckStatus, interrupted: boolean) {
  const { lastSuccessAt, received, written, startedAt, nextAt, more } = check
  const details = [lastSuccessAt === undefined ? 'No successful automatic check yet' : 'Last successful automatic check ' + full(lastSuccessAt)]
  if (received === 0) details.push('No records returned')
  else if (received !== undefined) details.push(received + ' received', written ? written + ' new or updated' : 'No changes')
  if (more) details.push('More pages available')
  if (interrupted) details.push('Current status unavailable')
  else if (startedAt !== undefined) details.push('Checking since ' + full(startedAt))
  else if (nextAt !== undefined) details.push('Next check scheduled for ' + full(nextAt))
  return details.join(' · ')
}

// The next check may read a different window from the previous page.
// A save receipt confirms the policy and never stands in for a page receipt.
export function SourceCheck({ automatic, check, collectedAt, interrupted }: {
  automatic: boolean
  check: HumanCheckStatus | undefined
  collectedAt: number | null
  interrupted: boolean
}) {
  if (!automatic || !check) {
    const detail = collectedAt === null ? 'No successful check yet' : 'Last successful check ' + full(collectedAt)
    return <span className="source-checked" title={automatic ? 'Automatic settings saved. Check status unavailable. ' + detail : detail}>
      {collectedAt === null ? automatic ? 'Saved' : 'Not yet' : shortCheck(collectedAt)}
      {automatic && <span>Awaiting status</span>}
    </span>
  }
  const { startedAt, lastSuccessAt, nextAt, more, issue } = check
  const last = lastSuccessAt === undefined ? undefined : shortCheck(lastSuccessAt, more)
  const detail = checkDetails(check, interrupted)
  if (interrupted) return <span className="source-checked" title={detail}>
    Status unknown{last && <span>{last}</span>}
  </span>
  if (startedAt !== undefined) return <span className="source-checked" data-running title={detail}>
    Checking…<span>Since {shortCheck(startedAt, true)}</span>
  </span>
  const scheduled = nextAt !== undefined ? shortCheck(nextAt, true) : undefined
  return <span className="source-checked" data-failed={!!issue || undefined} title={detail}>
    {issue ? 'Check failed' : last ?? 'Scheduled'}{!issue && last && more && ' · More'}
    {scheduled && <span>Next {scheduled}</span>}
  </span>
}
