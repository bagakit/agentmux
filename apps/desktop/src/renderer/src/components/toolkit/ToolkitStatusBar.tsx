import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ToolkitToolConfiguration } from '@agentmux/core/control'
import { Button } from '@agentmux/client-ui/components/Button'
import { AGENT_OBSERVATION_TOOL_ID, MOBILE_CONNECTION_TOOL_ID, resolveAgentObservationPreferences, resolvePerformancePreferences, resolveMobileConnectionPreferences } from '../../../../shared/toolkit-preferences'
import { useAppStore } from '../../store'
import { AutomationEntry } from '../automation/AutomationEntry'
import { PerformancePanel } from '../performance/PerformancePanel'
import { ToolkitPopover, type ToolkitPopoverSelection } from '../performance/PerformancePopover'
import { ToolkitIcon } from './ToolkitIcon'
import { MobileConnectionToolkit } from './MobileConnectionToolkit'
import { toolkitIdentity, useToolkitPackages, type ToolkitToolIdentity } from './use-toolkit-packages'
import { UserToolkitResult } from './UserToolkitResult'
import { performanceStatusMetrics } from '../performance/performance-status-metrics'
import { ToolkitStatusMetrics } from './ToolkitStatusMetrics'
import { useWorkbenchDocumentVisibility } from '../../lib/workbench-window-registry'
import { useToolkitScriptObservation } from './use-toolkit-script-observation'
import { retainedScriptStatusMetric } from './custom-status-metric'
import { api } from '../../lib/api'
import { AgentObservationToolkit } from './AgentObservationToolkit'

const ThemeActionMoreIcon = semanticIconComponent('action.more')
const ThemeNavigationBackIcon = semanticIconComponent('navigation.back')
const ThemeActionCloseIcon = semanticIconComponent('action.close')
const ThemeObjectPerformanceIcon = semanticIconComponent('object.performance')
const ThemeObjectPhoneIcon = semanticIconComponent('object.phone')
const ThemeObjectAgentIcon = semanticIconComponent('toolkit.agent')


const OVERFLOW_SELECTION = Symbol('toolkit-overflow')
const NO_TOOLS: readonly ToolkitToolConfiguration[] = []
const canShowMetric = (tool: ToolkitToolIdentity) => tool.showStatusMetric && tool.mode !== 'tui'
const CUSTOM_METRIC_PLACEHOLDER = [{ id: 'custom', label: 'Script metric', value: null }]
const UserTool = memo(function UserTool({ definition, selection, showMetrics }: { definition: ToolkitToolIdentity; selection: ToolkitPopoverSelection; showMetrics: boolean }) {
  const [visible, setVisible] = useState(false)
  const changed = useCallback((value: boolean) => setVisible(value), [])
  const documentVisible = useWorkbenchDocumentVisibility(document)
  const open = visible && selection.selectedToolId === definition.id
  const reading = useToolkitScriptObservation(api.toolkit, definition.id, showMetrics && documentVisible, open)
  const metrics = showMetrics ? [retainedScriptStatusMetric(reading.snapshot, reading.error || reading.sourceReason)] : undefined
  return <ToolkitPopover {...selection} toolId={definition.id} name={definition.name} icon={<ToolkitIcon icon={definition.icon} size={14} aria-hidden="true" />} label={definition.statusBar === 'label'} onVisibleChange={changed} metrics={metrics}>
    {close => <UserToolkitResult definition={definition} active={open} close={close} observation={showMetrics ? reading : undefined} />}
  </ToolkitPopover>
})
const Overflow = memo(function Overflow({ tools, selection }: { tools: readonly ToolkitToolIdentity[]; selection: ToolkitPopoverSelection }) {
  const chosen = tools.find(tool => tool.id === selection.selectedToolId)
  const [visible, setVisible] = useState(false)
  const changed = useCallback((value: boolean) => setVisible(value), [])
  return <ToolkitPopover {...selection} toolId={chosen?.id ?? OVERFLOW_SELECTION} name={chosen ? `More tools · ${chosen.name}` : 'More tools'} icon={<ThemeActionMoreIcon size={14} aria-hidden="true" />} onVisibleChange={changed} focusKey={chosen?.id ?? 'library'}>
    {close => chosen ? <><Button type="button" className="toolkit-overflow__back" onClick={() => selection.onSelectTool(OVERFLOW_SELECTION)}><ThemeNavigationBackIcon size={13} /> Back to tools</Button><UserToolkitResult key={chosen.id} definition={chosen} active={visible} close={close} /></> : <>
      <header className="performance-header"><div className="performance-title"><h2>More tools</h2></div><button type="button" className="performance-icon-button" data-toolkit-close aria-label="Close tool list" onClick={close}><ThemeActionCloseIcon size={14} /></button></header>
      <div className="performance-body toolkit-overflow__list">{tools.map(tool => <button type="button" className="toolkit-overflow__item" key={tool.id} onClick={() => selection.onSelectTool(tool.id)}><ToolkitIcon icon={tool.icon} size={16} /><span>{tool.name}</span></button>)}</div>
    </>}
  </ToolkitPopover>
})

/** One window-local selection coordinates existing popovers. Configuration is not a live result registry. */
export const ToolkitStatusBar = memo(function ToolkitStatusBar() {
  const preferences = useAppStore(state => state.config?.toolkit)
  const tools = preferences?.tools ?? NO_TOOLS
  const metadata = useToolkitPackages(tools, true)
  const enabled = useMemo(() => tools.filter(tool => tool.enabled).map(tool => toolkitIdentity(tool, metadata.packages)), [tools, metadata.packages])
  const performance = resolvePerformancePreferences(preferences ? { toolkit: preferences } : {})
  const mobileConnection = resolveMobileConnectionPreferences(preferences ? { toolkit: preferences } : {})
  const observation = resolveAgentObservationPreferences(preferences ? { toolkit: preferences } : {})
  const agentObservation = observation.enabled
  const performanceMetrics = useMemo(() => performanceStatusMetrics(resolvePerformancePreferences(preferences ? { toolkit: preferences } : {})), [preferences?.performance])
  const [selectedToolId, setSelectedToolId] = useState<string | symbol | null>(null)
  const select = useCallback((next: string | symbol | null, closing?: string | symbol) => setSelectedToolId(current => closing && current !== closing ? current : next), [])
  const selection = useMemo(() => ({ selectedToolId, onSelectTool: select }), [selectedToolId, select])
  const host = useRef<HTMLDivElement>(null)
  const measure = useRef<HTMLDivElement>(null)
  const divider = useRef<HTMLSpanElement>(null)
  const [visibleCount, setVisibleCount] = useState(0)
  const [visibleMetrics, setVisibleMetrics] = useState<readonly string[]>([])
  const overflow = useMemo(() => enabled.slice(visibleCount), [enabled, visibleCount])
  const showPerformanceMetrics = performance.enabled && performanceMetrics.length > 0
  const showDeviceMetrics = mobileConnection.enabled && mobileConnection.showActiveDevices === true
  const measureStrip = enabled.length > 0 || showPerformanceMetrics || showDeviceMetrics || agentObservation
  useLayoutEffect(() => {
    const node = host.current, metrics = measure.current
    if (!node || !metrics) return
    const footer = node.closest<HTMLElement>('.window-status-bar')
    if (!footer) return
    const update = () => {
      let available = footer.clientWidth
      let child: HTMLElement = node
      while (child.parentElement) {
        const parent = child.parentElement, style = getComputedStyle(parent)
        const siblings = Array.from(parent.children).filter((item): item is HTMLElement => item instanceof HTMLElement && item !== child && getComputedStyle(item).position !== 'absolute' && getComputedStyle(item).position !== 'fixed' && item.getBoundingClientRect().width > 0)
        for (const item of siblings) { available -= item.getBoundingClientRect().width }
        available -= parseFloat(style.paddingLeft || '0') + parseFloat(style.paddingRight || '0')
        available -= (parseFloat(style.columnGap) || 0) * siblings.length
        available -= (parseFloat(style.borderLeftWidth) || 0) + (parseFloat(style.borderRightWidth) || 0)
        if (parent === footer) break
        child = parent
      }
      // Reserve all built-in actions and the group boundary before fitting any
      // custom trigger. The overflow button takes one icon slot, including its gap.
      const gap = parseFloat(getComputedStyle(node).columnGap) || 0
      const slot = (item: HTMLElement) => item.getBoundingClientRect().width + gap
      let used = metrics.querySelector<HTMLElement>('[data-measure-builtins]')!.getBoundingClientRect().width
      const widths = Array.from(metrics.querySelectorAll<HTMLElement>('[data-measure-tool]'), slot)
      if (divider.current) used += slot(divider.current)
      let count = enabled.length
      const all = widths.reduce((sum, width) => sum + width, used)
      if (all <= available) used = all
      else if (widths.length) {
        used += slot(metrics.querySelector<HTMLElement>('[data-measure-overflow]')!)
        count = 0
        for (const width of widths) {
          if (used + width > available) break
          used += width
          count++
        }
      }
      setVisibleCount(count)
      const eligible = new Set(['performance', MOBILE_CONNECTION_TOOL_ID, AGENT_OBSERVATION_TOOL_ID, ...enabled.slice(0, count).map(tool => tool.id)])
      const showing: string[] = []
      for (const group of metrics.querySelectorAll<HTMLElement>('[data-measure-metrics]')) {
        const id = group.dataset.measureMetrics!
        const width = group.getBoundingClientRect().width
        if (!eligible.has(id) || used + width > available) continue
        used += width
        showing.push(id)
      }
      setVisibleMetrics(current => current.length === showing.length && current.every((id, index) => id === showing[index]) ? current : showing)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(footer)
    observer.observe(metrics)
    const left = footer.querySelector('.window-status-bar__surface-switch')
    const notices = footer.querySelector('.global-system-notices')
    if (left) observer.observe(left)
    if (notices) observer.observe(notices)
    return () => observer.disconnect()
  }, [enabled, performance.enabled, performance.statusBar, performanceMetrics, mobileConnection.enabled, mobileConnection.statusBar, mobileConnection.showActiveDevices, agentObservation])
  return <div ref={host} className="toolkit-statusbar">
    <div className="toolkit-statusbar__builtins" role="group" aria-label="Built-in tools"
      onFocus={({ currentTarget, target }) => {
        if (target.parentElement === currentTarget && currentTarget.scrollWidth > currentTarget.clientWidth) {
          target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }
      }}>
      <AutomationEntry />
      {agentObservation ? <AgentObservationToolkit {...selection} preferences={observation} showMetrics={visibleMetrics.includes(AGENT_OBSERVATION_TOOL_ID)} /> : null}
      <MobileConnectionToolkit {...selection} showMetrics={showDeviceMetrics && visibleMetrics.includes(MOBILE_CONNECTION_TOOL_ID)} />
      <PerformancePanel {...selection} showMetrics={showPerformanceMetrics && visibleMetrics.includes('performance')} />
    </div>
    {enabled.length > 0 && <>
      <span className="toolkit-statusbar__divider" ref={divider} aria-hidden="true" />
      <div className="toolkit-statusbar__custom" role="group" aria-label="Custom tools">
        {enabled.slice(0, visibleCount).map(tool => <UserTool key={tool.id} definition={tool} selection={selection} showMetrics={Boolean(canShowMetric(tool) && visibleMetrics.includes(tool.id))} />)}
        {visibleCount < enabled.length ? <Overflow tools={overflow} selection={selection} /> : null}
      </div>
    </>}
    {measureStrip ? <div ref={measure} className="toolkit-statusbar__measure" aria-hidden="true" inert>
      <span className="toolkit-statusbar__builtins" data-measure-builtins>
        <span className="window-status-bar__utility-button" />
        {agentObservation ? <span className="performance-trigger"><ThemeObjectAgentIcon size={14} /></span> : null}
        {mobileConnection.enabled ? <span className="performance-trigger"><ThemeObjectPhoneIcon size={14} />{mobileConnection.statusBar === 'label' ? <span>Phone connection</span> : null}</span> : null}
        {performance.enabled ? <span className="performance-trigger"><ThemeObjectPerformanceIcon size={14} />{performance.statusBar === 'label' ? <span>Performance</span> : null}</span> : null}
      </span>
      <span className="performance-trigger" data-measure-overflow />
      {enabled.map(tool => <span className="performance-trigger" data-measure-tool key={tool.id}><ToolkitIcon icon={tool.icon} size={14} />{tool.statusBar === 'label' ? <span>{tool.name}</span> : null}</span>)}
      {showPerformanceMetrics ? <span data-measure-metrics="performance"><ToolkitStatusMetrics metrics={performanceMetrics} /></span> : null}
      {showDeviceMetrics ? <span data-measure-metrics={MOBILE_CONNECTION_TOOL_ID}><ToolkitStatusMetrics metrics={[{ id: 'devices', label: '', value: null }]} /></span> : null}
      {agentObservation ? <span data-measure-metrics={AGENT_OBSERVATION_TOOL_ID}><ToolkitStatusMetrics metrics={[{ id: 'throughput', label: '', value: null }]} /></span> : null}
      {enabled.filter(canShowMetric).map(tool => <span data-measure-metrics={tool.id} key={tool.id}><ToolkitStatusMetrics metrics={CUSTOM_METRIC_PLACEHOLDER} /></span>)}
    </div> : null}
  </div>
})
