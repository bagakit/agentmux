import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { memo, useCallback, useEffect, useState } from 'react'
import type { AgentMuxRpcResult } from '@agentmux/core'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { MOBILE_CONNECTION_TOOL_ID, resolveMobileConnectionPreferences } from '../../../../shared/toolkit-preferences'
import { useAppStore } from '../../store'
import { ToolkitPopover, type ToolkitPopoverSelection } from '../performance/PerformancePopover'
import { MobileConnectionResult } from './MobileConnectionResult'
import { api } from '../../lib/api'
import { useWorkbenchDocumentVisibility } from '../../lib/workbench-window-registry'
import type { ToolkitStatusMetric } from './ToolkitStatusMetrics'

const ThemeObjectPhoneIcon = semanticIconComponent('object.phone')


/** Only an entry: official scripts, actions and receipts use the public Toolkit owner. */
export const MobileConnectionToolkit = memo(function MobileConnectionToolkit({ showMetrics = false, ...selection }: ToolkitPopoverSelection & { showMetrics?: boolean }) {
  const savedPreferences = useAppStore(state => state.config?.toolkit?.mobileConnection)
  const { enabled, statusBar } = resolveMobileConnectionPreferences({ toolkit: savedPreferences ? { mobileConnection: savedPreferences } : {} })
  const documentVisible = useWorkbenchDocumentVisibility(document)
  const metric = useActiveDevices(enabled && showMetrics && documentVisible)
  const [visible, setVisible] = useState(false)
  const changed = useCallback((value: boolean) => setVisible(value), [])
  if (!enabled) return null
  return <ToolkitPopover {...selection} toolId={MOBILE_CONNECTION_TOOL_ID} name="Phone connection" icon={<ThemeObjectPhoneIcon size={14} aria-hidden="true" />} label={statusBar === 'label'} metrics={showMetrics ? [metric] : undefined} onVisibleChange={changed}>
    {close => <MobileConnectionResult active={visible && selection.selectedToolId === MOBILE_CONNECTION_TOOL_ID} close={close} />}
  </ToolkitPopover>
})

export function activeDeviceReading(facts: AgentMuxRpcResult<'device.ls'>) {
  const devices = facts.devices.filter(device => device.revokedAt === undefined)
  return {
    online: devices.filter(device => device.online === true).length,
    unknown: devices.filter(device => device.online === undefined).length
  }
}

function useActiveDevices(active: boolean): ToolkitStatusMetric {
  const [reading, setReading] = useState<{ online: number; unknown: number; at: number } | null>(null)
  const [previous, setPrevious] = useState(true)
  const [issue, setIssue] = useState('')
  useEffect(() => {
    setPrevious(true)
    if (!active) return
    let live = true
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      try {
        const result = await api.deviceManagement.ls({})
        if (live) { setReading({ ...activeDeviceReading(result), at: Date.now() }); setPrevious(false); setIssue('') }
      } catch (cause) {
        if (live) { setPrevious(true); setIssue(presentError(cause)) }
      } finally {
        if (live) timer = setTimeout(() => void refresh(), 10_000)
      }
    }
    void refresh()
    return () => { live = false; clearTimeout(timer) }
  }, [active])
  const value = reading ? reading.unknown > 0 ? (reading.online > 0 ? `${reading.online}+` : null) : String(reading.online) : null
  const time = reading ? new Date(reading.at).toLocaleTimeString() : null
  return { id: 'devices', label: 'Connected devices', value, stale: previous && value != null,
    detail: [issue ? `Device status unavailable: ${issue}` : !reading ? 'Waiting for device status' : null,
      reading && reading.unknown > 0 ? `${reading.unknown} unconfirmed` : null, time].filter(Boolean).join(' · ') }
}
