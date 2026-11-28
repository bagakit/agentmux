import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useContext } from 'react'
import { RegionMenuEntryView, RegionSwapMenuRows, type RegionMenuEntry } from './RegionContextMenu'
import { WorkbenchLayoutMenuRows } from './WorkbenchLayoutMenuRows'
import { WorkbenchMenuScope } from './WorkbenchMenuScope'
import { WorkbenchMenuSubmenu } from './WorkbenchMenuSubmenu'

const Move = semanticIconComponent('action.replace')
const Close = semanticIconComponent('action.close')

/** Exact layout stays direct, with the move destinations together one level below it. */
export function AgentWorkfaceMenu({ entries, mode = 'agent' }: {
  entries: readonly RegionMenuEntry[]
  mode?: 'agent' | 'terminal' | 'layout'
}) {
  const Menu = useContext(WorkbenchMenuScope)
  const layout = entries.find(entry => entry.kind === 'layout')
  const moves = mode === 'layout' ? [] : entries.filter(entry => entry.kind === 'swaps' || entry.kind === 'promote' || entry.kind === 'window')
  const destinations = moves.map((entry, index) => entry.kind === 'swaps' && mode === 'agent'
    ? <RegionSwapMenuRows key={entry.kind} entries={entry.entries} Item={Menu.Item} />
    : <RegionMenuEntryView key={entry.kind} entry={entry} index={index} Item={Menu.Item} Separator={Menu.Separator}
        Sub={Menu.Sub} SubTrigger={Menu.SubTrigger} SubContent={Menu.SubContent} Portal={Menu.Portal} />)
  return <>
    {layout ? <WorkbenchLayoutMenuRows entries={layout.entries} Item={Menu.Item} Group={Menu.Group} Label={Menu.Label} /> : null}
    {mode === 'agent' && moves.length ? <WorkbenchMenuSubmenu label="Move or open" icon={<Move size={14} />} className="region-swap-menu"
      Sub={Menu.Sub} SubTrigger={Menu.SubTrigger} SubContent={Menu.SubContent} Portal={Menu.Portal}>
      {destinations}
    </WorkbenchMenuSubmenu> : destinations}
  </>
}

export function AgentWorkfaceClose({ onClose }: { onClose(): void }) {
  const Menu = useContext(WorkbenchMenuScope)
  return <Menu.Item className="tab-context-menu__item" onSelect={onClose}><Close size={14} /><span>Close workface…</span></Menu.Item>
}
