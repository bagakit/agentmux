import { bindingStatus } from '../../../shared/workbench-binding-status'
import { spaceMountKey } from '../../../shared/space-mount'
import type { AppState } from '../store'
import { observeSourceTabProjections } from './mounted-space-observation'
import { compactNotificationIdentity } from './notification-read-identity'
import type { ServiceNoticeItem } from './use-service-notices'

type SourceState = Pick<AppState, 'tabs' | 'layouts' | 'mountedSpaceObservations' | 'mountedSpaceSessions'>
export type BindingNotice = ServiceNoticeItem & { label: string; category: 'connections' | 'agents' }

/** Reuse the same qualified occurrences as app inspect. Only placed views can
 * ask for attention. An absent reader, detached history or a read in progress
 * cannot by itself establish a recovery failure. */
export function sourceBindingNotices(state: SourceState, get: () => AppState): BindingNotice[] {
  if (!state.mountedSpaceObservations || !Object.keys(state.mountedSpaceObservations).length) return []
  const tabs: AppState['tabs'] = {}
  for (const layout of Object.values(state.layouts)) for (const group of layout.groups) {
    for (const id of group.tabOrder) {
      const tab = state.tabs[id]
      if (tab?.source && state.mountedSpaceObservations[spaceMountKey(tab.source.reference)]) tabs[id] = tab
    }
  }
  const { mountedChecks } = observeSourceTabProjections({ tabs,
    mountedSpaceObservations: state.mountedSpaceObservations, mountedSpaceSessions: state.mountedSpaceSessions })
  const groups = new Map<string, typeof mountedChecks>()
  for (const row of mountedChecks) {
    const status = bindingStatus({ check: row.check, placed: true })
    if (status !== 'device' && status !== 'recovery') continue
    const source = tabs[row.tabId]!.source!
    const id = status === 'device' ? ['device', source.reference.runtimeId] : [row.check, row.tabId]
    const key = compactNotificationIdentity(JSON.stringify(id))
    const items = groups.get(key)
    if (items) items.push(row)
    else groups.set(key, [row])
  }
  const result: BindingNotice[] = []
  for (const [id, rows] of groups) {
    const { tabId, check } = rows[0]!, tab = tabs[tabId]!, source = tab.source!
    const device = bindingStatus({ check, placed: true }) === 'device'
    const denied = check === 'accessDenied'
    const snapshot = state.mountedSpaceObservations[spaceMountKey(source.reference)]
    const label = (snapshot?.snapshot ?? snapshot?.lastPresentSnapshot)?.scope.space?.name || tab.name || 'Original space'
    const count = new Set(rows.map(row => row.tabId)).size
    const step = device ? `${count} ${count === 1 ? 'tab' : 'tabs'} waiting for the device` : denied ? 'Session access denied'
      : check === 'otherRun' ? 'The saved run has changed' : check === 'creationRetired' ? 'The original session was retired'
      : 'The source could not find this session'
    const mode = device ? 'The source could not be reached. Tabs and drafts are kept.'
      : 'Your tab and drafts are kept. No new session was started.'
    const restore = denied ? 'Check access on the original device, then reopen the tab.' :
      device ? 'Check the device connection, then open the original tab.' : 'Open the original tab to review its session.'
    result.push({ id, label, category: device ? 'connections' : 'agents',
      cause: compactNotificationIdentity(JSON.stringify(rows)),
      notice: { kind: denied ? 'process-degraded' : 'indeterminate', notice: { step, mode, restore } },
      action: { label: 'Open original tab', run() {
        const current = get(), latest = current.tabs[tabId]
        if (!latest?.source || latest.workspaceId !== tab.workspaceId ||
            spaceMountKey(latest.source.reference) !== spaceMountKey(source.reference)) return
        // The display workspace can differ from the resource workspace.
        for (const [displayId, layout] of Object.entries(current.layouts)) {
          const group = layout.groups.find(item => item.tabOrder.includes(tabId))
          if (group) { current.activateTab(displayId, group.id, tabId); return }
        }
      } }
    })
  }
  return result
}

// Source updates can be much more frequent than a change to the inbox.
// Reuse presentation only, never a membership record or a Run decision.
export function createSourceNoticeSelector(get: () => AppState) {
  let previous: SourceState | undefined, items: BindingNotice[] = []
  return ({ tabs, layouts, mountedSpaceObservations, mountedSpaceSessions }: SourceState) => {
    if (previous && previous.tabs === tabs && previous.layouts === layouts &&
        previous.mountedSpaceObservations === mountedSpaceObservations && previous.mountedSpaceSessions === mountedSpaceSessions) return items
    previous = { tabs, layouts, mountedSpaceObservations, mountedSpaceSessions }
    const next = sourceBindingNotices(previous, get)
    if (items.length !== next.length || next.some((item, i) => item.id !== items[i]?.id ||
        item.cause !== items[i]?.cause || item.label !== items[i]?.label)) items = next
    return items
  }
}
