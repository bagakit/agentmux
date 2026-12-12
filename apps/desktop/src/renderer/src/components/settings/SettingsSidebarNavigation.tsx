import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { Fragment, useLayoutEffect, useRef, useState } from 'react'
import { LocalNodeRecoveryDot } from './LocalNodeRecovery'
import { LiquidSelectionSurface } from '../LiquidSelectionSurface'
import { SETTINGS_GROUPS, settingsDomains, type SettingsNavGroup, type SettingsModule } from './settings-catalog'

const OverviewIcon = semanticIconComponent('object.board')
const DisclosureIcon = semanticIconComponent('navigation.disclosure')

/** Local navigation disclosure only; editor lifetime and search remain in SettingsPanel. */
export function SettingsSidebarNavigation({ groups, nodeAttention, selected, activeGroup, navigationGroup, searching, visible, navigationKey, onOpen }: {
  groups: SettingsNavGroup[]
  nodeAttention?: boolean
  selected: string | null
  activeGroup?: SettingsModule['group'] | undefined
  navigationGroup?: SettingsModule['group'] | undefined
  searching: boolean
  visible: boolean
  navigationKey: object
  onOpen: (id: string, field?: string) => void
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(groups.map(group => group.id)))
  const [collapsedDomains, setCollapsedDomains] = useState<Set<string>>(() => new Set())
  const nav = useRef<HTMLElement>(null)
  const previousNavigation = useRef({ activeGroup, navigationKey, searching })
  useLayoutEffect(() => {
    const previous = previousNavigation.current
    previousNavigation.current = { activeGroup, navigationKey, searching }
    // Search visits and returning to their origin preserve manual disclosure choices.
    const reveal = previous.navigationKey !== navigationKey ? navigationGroup
      : !searching && !previous.searching && previous.activeGroup !== activeGroup ? activeGroup : undefined
    if (!reveal) return
    setExpanded(current => current.has(reveal) ? current : new Set([...current, reveal]))
    const domain = SETTINGS_GROUPS.find(group => group.id === reveal)?.domain
    if (domain) setCollapsedDomains(current => current.has(domain) ? toggle(current, domain) : current)
  }, [activeGroup, navigationGroup, navigationKey, searching])

  // A directory or deep link can open an editor far outside the visible sidebar.
  // Move only this scroller, once per selection. Manual reading and input stay put.
  const pendingScroll = useRef(false)
  useLayoutEffect(() => { pendingScroll.current = Boolean(visible && selected) }, [visible, selected, searching, navigationKey])
  useLayoutEffect(() => {
    const container = nav.current
    if (!visible || !selected || !container) return
    let compact = !container.clientHeight
    const reveal = () => {
      const target = container.querySelector<HTMLElement>('[aria-current="page"]')
      if (!target || target.closest('[hidden]')) return
      pendingScroll.current = false
      const bounds = container.getBoundingClientRect()
      const row = target.getBoundingClientRect()
      // The workbench launcher floats over the bottom-left of the last row.
      const bottom = bounds.bottom - (parseFloat(getComputedStyle(container).paddingBottom) || 0)
      if (row.top < bounds.top) container.scrollTop += row.top - bounds.top
      else if (row.bottom > bottom) container.scrollTop += row.bottom - bottom
    }
    if (pendingScroll.current && !compact) reveal()
    // The compact picker hides this nav without unmounting it. Reveal once on
    // return, leaving manual scroll alone throughout ordinary desktop resizes.
    const resize = new ResizeObserver(() => {
      const hidden = !container.clientHeight
      if (compact && !hidden) reveal()
      compact = hidden
    })
    resize.observe(container)
    return () => resize.disconnect()
  }, [visible, selected, searching, navigationKey, expanded, collapsedDomains])

  return <nav ref={nav} aria-label="Settings sections">
    {/* Disclosure moves later rows without resizing them. Rebind this local decoration to its new geometry. */}
    <LiquidSelectionSurface key={[...expanded, ...collapsedDomains].sort().join(' ')} selected={selected} active={visible} targetAttribute="data-settings-target" />
    {!searching ? <button type="button" className={selected === 'overview' ? 'selected' : ''} aria-current={selected === 'overview' ? 'page' : undefined} data-settings-target="overview" data-settings-overview-nav onClick={() => onOpen('overview')}>
      <OverviewIcon size={15} /><span><strong>Overview</strong></span>
    </button> : null}
    {settingsDomains(groups).map(({ name, children }) => {
      const direct = children.find(group => group.title === name)
      const open = searching || (direct ? expanded.has(direct.id) : !collapsedDomains.has(name))
      const id = `settings-domain-${children[0]!.id}`
      return <section key={name} className="settings-nav-domain" data-settings-domain={name} aria-label={name}>
        {searching ? <h3 className="settings-domain-label">{name}</h3> :
          <button type="button" className="settings-nav-group settings-domain-label" data-settings-domain-toggle={name}
            data-settings-group-toggle={direct?.id} aria-expanded={open} aria-controls={id}
            onClick={() => direct ? setExpanded(current => toggle(current, direct.id)) : setCollapsedDomains(current => toggle(current, name))}>
            {name}{!open && nodeAttention && children.some(group => group.id === 'cluster') && <LocalNodeRecoveryDot />}
            <DisclosureIcon size={12} aria-hidden="true" />
          </button>}
        <div id={id} hidden={!open}>
          {children.map(group => renderGroup(group, open))}
        </div>
      </section>
    })}
  </nav>

  function renderGroup(group: SettingsNavGroup, domainOpen: boolean) {
    const open = searching || expanded.has(group.id)
    const single = group.items.length === 1 && group.items[0]?.title === group.title
    const renderItem = (item: SettingsModule) => renderDestination(item, domainOpen && open && item.id === 'network-node' && !!nodeAttention)
    return <div key={group.id} className="settings-nav-section" data-settings-group={group.id}>
      {group.title !== group.domain && !single && (searching ? <p className="settings-nav-group">{group.title}</p> :
        <button type="button" className="settings-nav-group" data-settings-group-toggle={group.id} aria-expanded={open}
          aria-controls={`settings-nav-${group.id}`} title={group.description} onClick={() => setExpanded(current => toggle(current, group.id))}>
          {group.title}{group.id === 'cluster' && domainOpen && !open && nodeAttention ? <LocalNodeRecoveryDot /> : null}<DisclosureIcon size={12} aria-hidden="true" />
        </button>)}
      <div id={`settings-nav-${group.id}`} className="settings-nav-items" hidden={!open && !single}>
        {sidebarRows(group.items).map(row => {
          if (!('children' in row)) return renderItem(row)
          const Icon = row.icon
          return <div key={row.id} role="group" aria-label={row.title}>
            <div className="settings-nav-branch" aria-hidden="true"><Icon size={15} />{row.title}</div>
            <div className="settings-nav-children">{row.children.map(renderItem)}</div>
          </div>
        })}
      </div>
    </div>
  }

  function renderDestination(item: SettingsModule, showRecovery: boolean) {
    const Icon = item.icon
    return <Fragment key={item.id}>
      <button type="button" className={selected === item.id ? 'selected' : ''} aria-current={selected === item.id ? 'page' : undefined} title={`${item.title}: ${item.description}`} data-settings-target={item.id} onClick={() => onOpen(item.id)}>
        {!item.branch && <Icon size={15} animation={item.selectionAnimation && selected === item.id ? 'selection' : 'none'} />}
        <span><strong>{item.title}</strong></span>
        {showRecovery ? <LocalNodeRecoveryDot /> : null}
      </button>
      {!searching && item.subpages ? <div className="settings-nav-children" id={`settings-children-${item.id}`} role="group" aria-label={item.title}>
        {item.subpages.map(child => {
          const target = `${item.id}:${child.field}`
          return <button key={child.field} type="button" data-settings-target={target} className={selected === target ? 'selected' : ''} aria-current={selected === target ? 'page' : undefined} onClick={() => onOpen(item.id, child.field)}>
            <span><strong>{child.title}</strong></span>
          </button>
        })}
      </div> : null}
    </Fragment>
  }
}

// Only adjacent siblings share a label. Filtering must never reorder destinations.
function sidebarRows(items: SettingsModule[]) {
  type Branch = Pick<SettingsModule, 'id' | 'title' | 'icon'> & { children: SettingsModule[] }
  const rows: (SettingsModule | Branch)[] = []
  for (const item of items) {
    const previous = rows.at(-1)
    if (!item.branch) rows.push(item)
    else if (previous && 'children' in previous && previous.title === item.branch) previous.children.push(item)
    else rows.push({ id: item.id, title: item.branch, icon: item.icon, children: [item] })
  }
  return rows
}

function toggle(current: Set<string>, key: string) {
  const next = new Set(current)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  return next
}
