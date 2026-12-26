import { dialog } from 'electron'
import { AgentMuxError, APP_PAGE_ACTIONS, HUMAN_CONTEXT_PAGE_KEY, type AppPageAction, type AppPageGrantRequest } from '@agentmux/core/control'
import type { WorkbenchWindows } from './workbench-windows.js'

const actions: Record<AppPageAction, string> = {
  focus: 'Open the page',
  scroll: 'Scroll the visible reading area',
  capture: 'Take screenshots of visible content, including private messages. Each screenshot requires a new notification.'
}

/** Restoring access from a callerless Unix command still needs the person, unlike a click in Settings. */
export async function confirmPageDefault(windows: Pick<WorkbenchWindows, 'windowForDocument'>, key: string, signal?: AbortSignal) {
  const action = APP_PAGE_ACTIONS.find(name => key === HUMAN_CONTEXT_PAGE_KEY + '.' + name)
  const detail = action ? actions[action] : key === 'browser.agentAutomation'
    ? 'Run page scripts in signed-in Browsers. Scripts can submit forms and spend money.'
    : key === 'browser.agentScreenshots' ? 'Take screenshots of Browser pages, including signed-in content.' : undefined
  if (!detail) return
  const parent = windows.windowForDocument()
  const result = await dialog.showMessageBox(parent, {
    type: 'warning', buttons: ['Cancel', 'Allow for all local Agents'], defaultId: 0, cancelId: 0,
    ...(signal && { signal }),
    message: action ? 'Restore Human Context access for all local Agents?' : 'Allow Browser access for Agents?',
    detail: detail + '\n\nThis setting stays on until you turn it off in ' + (action ? 'Access & Permissions.' : 'Browser settings.')
  })
  if (result.response !== 1 || signal?.aborted || parent.isDestroyed() || parent !== windows.windowForDocument())
    throw new AgentMuxError('The change was not confirmed. Review the saved permission in Settings.', 'CONTROL_PERMISSION_DENIED')
}

/** A Unix connection identifies an account. The local person confirms this particular delegation. */
export async function confirmAppPageGrant(windows: Pick<WorkbenchWindows, 'windowForDocument'>,
  request: Required<AppPageGrantRequest>, signal?: AbortSignal) {
  const parent = windows.windowForDocument(request)
  const current = () => !signal?.aborted && !parent.isDestroyed() && parent === windows.windowForDocument() &&
    parent === windows.windowForDocument(request)
  if (!current()) return false
  const { agentSessionId, runId, surface, allow, ttlMs, windowId, documentGeneration } = request
  const duration = ttlMs % 60_000 === 0 ? ttlMs / 60_000 + ' min' : ttlMs / 1000 + ' s'
  const result = await dialog.showMessageBox(parent, {
    type: 'warning', buttons: ['Cancel', 'Allow for ' + duration], defaultId: 0, cancelId: 0,
    ...(signal && { signal }),
    message: 'Allow this Agent to use “' + surface + '” for ' + duration + '?',
    detail: [
      ...allow.map(action => '• ' + actions[action]), '',
      'Agent Session  ' + agentSessionId, 'Run  ' + runId, 'Window  ' + windowId, 'Document  ' + documentGeneration, '',
      'This replaces any previous grant for this Agent and page. Revoking this exception leaves the defaults in Access & Permissions unchanged.'
    ].join('\n')
  })
  return result.response === 1 && current()
}
