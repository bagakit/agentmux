import type { RefObject } from 'react'
import { flushSync } from 'react-dom'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useAppStore } from '../store'
import { SurfaceModeSwitch } from './SurfaceModeSwitch'

const CardsIcon = semanticIconComponent('layout.grid')
const ListIcon = semanticIconComponent('object.list')
const MapIcon = semanticIconComponent('object.map')
const options = [
  { value: 'cards', ariaLabel: 'Cards', label: <><CardsIcon size={14} /><span>Cards</span></> },
  { value: 'list', ariaLabel: 'List', label: <><ListIcon size={14} /><span>List</span></> },
  { value: 'map', ariaLabel: 'Map', label: <><MapIcon size={14} /><span>Map</span></> }
] as const

export function FocusViewSwitch({ layoutRows, active = true }: { layoutRows?: RefObject<HTMLDivElement | null> | undefined; active?: boolean }) {
  const view = useAppStore(state => state.focusView === 'map' ? 'map' : state.focusTaskLayout)
  function change(mode: typeof view) {
    if (mode === view) return
    const state = useAppStore.getState()
    if (mode === 'map') { state.setFocusView('map'); return }
    const port = layoutRows?.current
    const viewport = port?.getBoundingClientRect()
    const visible = (node: Element) => {
      const box = node.getBoundingClientRect()
      return viewport && box.height > 0 && box.bottom > viewport.top && box.top < viewport.bottom
    }
    const selected = port?.querySelector('[data-focus-agent-selected="true"]')
    const anchor = view === 'map' ? undefined : selected && visible(selected) ? selected
      : port && Array.from(port.querySelectorAll('[data-focus-card-key], .focus-project-frame__heading')).find(visible)
    const before = anchor?.getBoundingClientRect().top
    flushSync(() => {
      state.setFocusTaskLayout(mode)
      if (view === 'map') state.setFocusView('list')
    })
    if (port && anchor?.isConnected && before !== undefined) port.scrollTop += anchor.getBoundingClientRect().top - before
  }
  return <SurfaceModeSwitch value={view} onChange={change} active={active} semantics="pressed" className="focus-view-switch" ariaLabel="Focus view" options={options} />
}
