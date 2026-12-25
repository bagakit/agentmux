import { useEffect, useRef, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../../lib/api'
import { sourceKey } from '../../lib/context-source'
import type { CollectionChoice } from './ConversationCollection'
import { readConversation, type Conversation } from './inboxPages'

type Receipt = {
  item?: Conversation
  message: string
  state: 'collecting' | 'failed' | 'saved' | 'opened'
  policyConfirmed?: boolean
  refreshed?: Conversation | null
  readingRevision?: string
}

export function useConversationCollection() {
  const [receipts, report] = useState(new Map<string, Receipt>())

  // A link already verified one local preview. Keep only that row, separate
  // from action receipts, until a later directory read or operation takes over.
  const [linkedPreview, confirmPreview] = useState<Conversation>()

  // Keep the page cursor and every other conversation intact while this source changes.
  function remember(receipt: Receipt & { item: Conversation }) {
    const key = sourceKey(receipt.item.source)
    confirmPreview(row => row && sourceKey(row.source) === key ? undefined : row)
    report(last => new Map(last).set(key, receipt))
    if (receipt.state === 'collecting') return
    // The receipt confirms the operation. A failed or empty lookup leaves the current settings unconfirmed.
    void readConversation(receipt.item.source).catch(() => null).then(item => {
      report(last => last.get(key) === receipt ? new Map(last).set(key, { ...receipt, refreshed: item ?? null }) : last)
    })
  }

  const imports = useRef(new Map<string, AbortController>())
  useEffect(() => {
    const active = imports.current
    return () => { for (const job of active.values()) job.abort() }
  }, [])

  async function collectPage(item: Conversation, choice: CollectionChoice = {}) {
    const { source } = item
    const id = sourceKey(source)
    if (!item.enabled || imports.current.has(id)) return
    const job = new AbortController()
    imports.current.set(id, job)
    remember({ item, message: '', state: 'collecting' })
    let confirmed = item
    let received = 0, written = 0, pages = 0
    let published = { revision: item.revision, written: 0 }
    let nextRefresh = 0
    const progress = () => pages ? pages + (pages === 1 ? ' page' : ' pages') + ' · ' + written + ' saved. ' : ''
    const enable = choice.keepText && item.retention === 'metadata'
    try {
      if (choice.cancelRange) {
        const result = await api.userContext.call('context.source', {
          source, enabled: true, retention: item.retention, expectedRevision: item.revision, cancelRange: choice.cancelRange
        })
        remember({ item: result, message: 'Backfill stopped. Saved messages kept.', state: 'opened' })
        return
      }
      if (enable) {
        confirmed = await api.userContext.call('context.source', {
          source, enabled: true, retention: 'full', expectedRevision: item.revision
        })
      }
      // Each response owns the next revision. Never resubmit dates, retry an uncertain write or
      // start another check beyond the finite window chosen by the user.
      while (!job.signal.aborted) {
        const { page, ...updated } = await api.userContext.call('context.collect', {
          source, expectedRevision: confirmed.revision, ...(!pages && choice.range && { range: choice.range }),
          ...(!pages && choice.restartWindow && { restartWindow: true })
        })
        if (updated.issue) {
          const interrupted = updated.range || choice.range ? 'History import incomplete. ' : ''
          remember({ item: updated, policyConfirmed: !!enable, message: interrupted + progress() + updated.issue, state: 'failed' })
          return
        }
        if (!page) {
          remember({ item: updated, state: 'opened', policyConfirmed: !!enable, message: progress() + 'No page receipt. Showing the latest saved messages.' })
          return
        }
        pages++
        received += page.received
        written += page.written
        const counts = !received ? 'No records returned'
          : received + ' received · ' + (written ? written + ' new or updated' : 'No changes')
        const more = updated.more && updated.coverage === 'partial' && updated.revision !== confirmed.revision
        if (!more || job.signal.aborted) {
          const note = choice.range && item.issue && !more ? '. Regular check not retried.' : ''
          remember({ item: updated, message: (more ? 'Paused · ' : '') + counts + note, state: 'saved' })
          return
        }
        confirmed = updated
        // Show the first confirmed write immediately. The final receipt always
        // refreshes the reader, even when a burst of pages fits between reads.
        const now = performance.now()
        if (written > published.written && now >= nextRefresh) {
          published = { revision: updated.revision, written }
          nextRefresh = now + 2000
        }
        remember({ item: updated, message: pages + (pages === 1 ? ' page · ' : ' pages · ') + counts, state: 'collecting', readingRevision: published.revision })
      }
      // Paused during the policy write. No first page owns the dates yet.
      remember({ item: confirmed, message: 'Import paused before collection started. Your dates are still available.', state: 'opened' })
      if (choice.range) return confirmed.revision
    } catch (error) {
      const reason = presentError(error) || 'Check the original source.'
      const policyConfirmed = !!enable && confirmed !== item
      const message = policyConfirmed ? 'Import unconfirmed. ' + reason : reason
      remember({ item: confirmed, policyConfirmed, message: progress() + message, state: 'failed' })
      // Return the acknowledged policy revision, never guess that dates arrived.
      if (choice.range && pages === 0) return confirmed.revision
    } finally {
      imports.current.delete(id)
    }
  }

  function refresh(mode: 'manual' | 'live') {
    confirmPreview(row => row === linkedPreview ? undefined : row)
    // A live directory replaces the row snapshot, not the outcome of the user's
    // last action. Never retire an operation that finished during the read.
    report(last => {
      const next = new Map(last)
      for (const [key, receipt] of last) {
        const previous = receipts.get(key)
        if (receipt.state === 'collecting' || receipt.item !== previous?.item || receipt.state !== previous?.state) continue
        if (mode === 'manual') next.delete(key)
        else if (receipt.item) {
          const { item, refreshed, ...feedback } = receipt
          next.set(key, feedback)
        }
      }
      return next
    })
  }

  return { receipts, remember, linkedPreview, confirmPreview, collectPage, refresh, pause: (id: string) => imports.current.get(id)?.abort() }
}
