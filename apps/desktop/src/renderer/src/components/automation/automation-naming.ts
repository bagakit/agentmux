import type { Row } from '@agentmux/automation'
import type {
  AutomationNameChange, AutomationNameOffer, AutomationNameStatus, AutomationNamingController,
} from '@agentmux/client-ui/automation'
import type { AutomationConnection } from '../../../../shared/contracts'
import { api } from '../../lib/api'

function target(row: Row) {
  return { ref: { ...row.ref, hostId: 'local' }, basis: row.basis, expectedTitle: row.title }
}

/** Main authenticates the captured connection and checks each reply against its exact input.
 * Send independent groups so that an older or disconnected peer cannot block healthy owners. */
export function createNamingController(
  origin: (ref: Row['ref']) => AutomationConnection | undefined,
  current: (ref: Row['ref']) => boolean,
  rejected: (error: unknown) => boolean,
  refresh: (host: string) => void,
): AutomationNamingController {
  async function byOwner<T extends { row: Row }, R>(
    items: readonly T[],
    skipped: (unsupported: boolean) => R,
    failed: (error: unknown) => R,
    send: (host: string, route: AutomationConnection | undefined, group: T[]) => Promise<R[]>,
  ) {
    const results: R[] = []
    const groups = new Map<AutomationConnection | undefined, number[]>()
    items.forEach(({ row }, index) => {
      const supported = row.actions.includes('naming')
      if (!supported || !current(row.ref)) {
        results[index] = skipped(!supported)
        return
      }
      const route = origin(row.ref)
      const indexes = groups.get(route) ?? []
      indexes.push(index)
      groups.set(route, indexes)
    })
    await Promise.all([...groups].map(async ([route, indexes]) => {
      const group = indexes.map(i => items[i]!)
      try {
        const reply = await send(group[0]!.row.ref.hostId, route, group)
        indexes.forEach((index, n) => { results[index] = reply[n]! })
      } catch (error) {
        for (const index of indexes) results[index] = failed(error)
      }
    }))
    return results
  }
  return {
    preview(rows) {
      return byOwner<{ row: Row }, AutomationNameOffer>(rows.map(row => ({ row })),
        unsupported => ({ status: unsupported ? 'unsupported' : 'unavailable' }),
        () => ({ status: 'unavailable' }),
        async (host, route, group) => {
          const items = group.map(({ row }) => target(row))
          const reply = await api.automation.workspace(host, 'automation.naming.preview', { items }, route)
          return reply.items.map((item, i) => current(group[i]!.row.ref) ? item : { status: 'unavailable' })
        })
    },
    publish(changes) {
      return byOwner<AutomationNameChange, AutomationNameStatus>(changes, () => 'denied',
        error => rejected(error) ? 'denied' : 'unknown', async (host, route, group) => {
          const items = group.map(({ row, request }) => ({ ...target(row), ...request }))
          try {
            if (items.every(item => 'title' in item)) {
              const reply = await api.automation.workspace(host, 'automation.naming.apply', { items }, route)
              return reply.items.map(item => item.status)
            }
            if (items.every(item => 'appliedOperationId' in item)) {
              const reply = await api.automation.workspace(host, 'automation.naming.undo', { items }, route)
              return reply.items.map(item => item.status)
            }
            // A confirmation names exactly one operation. Never shift per-item receipts.
            return items.map(() => 'denied')
          } finally {
            if (current(group[0]!.row.ref)) refresh(host)
          }
        })
    },
  }
}
