import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { HumanSource } from '@agentmux/core'
import { Button } from '@agentmux/client-ui/components/Button'
import { sourceKey } from '../../../lib/context-source'
import { useSettingsSave } from '../SettingsSaveBar'
import { humanConnectorName } from './HumanConnectorCatalog'
import { applySourceTiming, type ListedSource, type TimingOutcome, type TimingTarget } from './source-timing-batch'

interface Batch {
  automatic: boolean
  scope: string | null
  pending: ReadonlySet<string>
  results: TimingOutcome[]
}

// Freeze identities at the user's click. Results belong to that batch even if
// filtering, a page change or another selection changes which rows are visible.
export function useSourceTimingBatch(
  selected: ReadonlyMap<string, TimingTarget>,
  lookup: (key: string) => ListedSource | undefined,
  busy: (key: string) => boolean,
  commit: (before: ListedSource, after: HumanSource, original?: ListedSource) => void
) {
  const action = useSettingsSave()
  const [batch, setBatch] = useState<Batch>()
  const scope = useMemo(() => JSON.stringify([...selected.keys()]), [selected])
  const sameSelection = batch?.scope === scope
  const status = useRef<HTMLSpanElement>(null)
  // A previous failure remains readable, but reselecting its sources must not
  // revive a retry the user has already left behind.
  useLayoutEffect(() => {
    setBatch(previous => previous?.scope && previous.scope !== scope ? { ...previous, scope: null } : previous)
  }, [scope])

  function start(automatic: boolean, retry?: TimingTarget[]) {
    if (action.saving) return
    const targets = retry ?? [...selected.values()]
    if (!targets.length) return
    const entries = targets.map(({ source, displayName }) => {
      const key = sourceKey(source)
      return { source, displayName, busy: busy(key), current: retry ? undefined : lookup(key) }
    })
    const pending = new Set(entries.filter(entry => !entry.busy).map(entry => sourceKey(entry.source)))
    const outcomes = new Map<string, TimingOutcome>()
    function adopt(before: ListedSource, after: HumanSource) {
      const original = lookup(sourceKey(before.source))
      if (original) commit(before, after, original)
    }
    void action.run(async () => {
      setBatch({ automatic, scope, pending, results: [] })
      try {
        await applySourceTiming(entries, automatic, adopt, outcome => {
          const key = sourceKey(outcome.target.source)
          outcomes.set(key, outcome)
          if (outcome.observed) adopt(outcome.observed, outcome.observed)
          // A slow sibling must not keep a confirmed row locked.
          setBatch(previous => {
            if (!previous?.pending.has(key)) return previous
            const remaining = new Set(previous.pending)
            remaining.delete(key)
            return { ...previous, pending: remaining }
          })
        })
      } finally {
        const results = entries.flatMap(entry => outcomes.get(sourceKey(entry.source)) ?? [])
        setBatch(previous => previous && { ...previous, pending: new Set(), results })
      }
    })
  }
  const failed = batch?.results.filter(row => row.state === 'failed') ?? []
  const skipped = batch?.results.filter(row => row.state === 'skipped') ?? []
  const updated = batch?.results.filter(row => row.state === 'changed').length ?? 0
  const unchanged = batch?.results.filter(row => row.state === 'unchanged').length ?? 0
  const controls = <div className="context-actions source-timing-actions" role="group" aria-label="Automatic collection for selected sources">
    <Button aria-disabled={action.saving || undefined} onClick={() => start(true)}>Enable automatic</Button>
    <Button aria-disabled={action.saving || undefined} onClick={() => start(false)}>Turn off automatic</Button>
  </div>
  const feedback = batch && (sameSelection || action.saving || !!failed.length) && <div data-timing-result="">
    <div className="context-actions">
      <span role="status" tabIndex={-1} ref={status}>{!sameSelection && 'Previous selection · '}{action.saving
        ? (batch.automatic ? 'Enabling automatic collection…' : 'Turning off automatic collection…')
        : <>{batch.automatic ? 'Automatic' : 'On demand'} · {updated} updated · {unchanged} unchanged
          {!!skipped.length && <> · {skipped.length} skipped</>}{!!failed.length && <> · {failed.length} failed</>}</>}</span>
      {failed.length > 0 && sameSelection && <Button onClick={event => {
        if (event.currentTarget === event.currentTarget.ownerDocument.activeElement) status.current?.focus()
        start(batch.automatic, failed.map(row => row.target))
      }}>Retry failed</Button>}
      {!sameSelection && !action.saving && <Button onClick={() => setBatch(undefined)}>Dismiss</Button>}
    </div>
    {action.error && <p role="alert">{action.error}</p>}
    {failed.length + skipped.length > 0 && <details open={failed.length > 0}>
      <summary>Sources not updated ({failed.length + skipped.length})</summary>
      <ul>{[...failed, ...skipped].map(({ target: { displayName, source }, state, detail }) =>
        <li key={sourceKey(source)}>
          {displayName && <><strong>{displayName}</strong> · </>}{humanConnectorName(source.adapterId)}
          {' · '}<code>{source.accountId} · {source.channelId}</code>
          <p role={state === 'failed' ? 'alert' : undefined}>{detail}</p>
        </li>)}</ul>
    </details>}
  </div>
  return { controls, feedback, pending: batch?.pending }
}
