import { SemanticIcon, semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useRef, useState } from 'react'
import type { AppConfig } from '../../../../shared/contracts'
import { settingsDomains, type SettingsModule, type SettingsNavGroup } from './settings-catalog'
import { resolveBrandHero } from '../../lib/brand-hero'

const ThemeNavigationDisclosureIcon = semanticIconComponent('navigation.disclosure')


function summary(item: SettingsModule, config: AppConfig) {
  const full = item.savedSummary(config)
  if (!item.compactSummary) return full
  return <span className="settings-overview__fact" title={full}>
    <span>{full}</span> <span aria-hidden="true">{item.compactSummary(config)}</span>
  </span>
}

/** Presentation only. The parent passes published configuration and the original section catalog. */
export function SettingsOverviewPane<Module extends SettingsModule>({ config, groups, onOpen, active = true, notice }: {
  config: AppConfig
  groups: SettingsNavGroup<Module>[]
  onOpen: (section: Module['id']) => void
  active?: boolean
  notice?: string | undefined
}) {
  // The saved choice, never the Appearance draft: the hero shows what the app is set to.
  const reader = useRef<HTMLDivElement>(null)
  function visitGroup(id: string) {
    const pane = reader.current
    const section = pane?.querySelector<HTMLElement>(`[data-settings-group="${id}"]`)
    if (pane && section) {
      pane.scrollTop += section.getBoundingClientRect().top - pane.getBoundingClientRect().top
      section.focus({ preventScroll: true })
    }
  }
  const hero = resolveBrandHero('banner', config.appearance.appIcon)
  const domains = settingsDomains(groups)
  const shortcuts = groups.flatMap(group => group.items)
    .filter(item => item.overviewShortcut !== undefined)
    .sort((left, right) => left.overviewShortcut! - right.overviewShortcut!)
  const [documentVisible, setDocumentVisible] = useState(() => document.visibilityState !== 'hidden')
  useEffect(() => {
    if (!active) return
    const onVisibilityChange = () => setDocumentVisible(document.visibilityState !== 'hidden')
    onVisibilityChange()
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => document.removeEventListener('visibilitychange', onVisibilityChange)
  }, [active])

  return (
    <div ref={reader} className="settings-content__scroll settings-overview" data-settings-overview data-document-visible={active && documentVisible}>
      <div className="settings-overview__hero" data-realm={hero.realm} data-art-realm={hero.artRealm}>
        <img className="settings-overview__art" src={hero.art} alt="" aria-hidden="true" onError={(event) => { event.currentTarget.hidden = true }} />
        <span className="brand-colophon settings-overview__colophon" aria-hidden="true">{hero.colophon}</span>
        <span className="settings-overview__sweep" aria-hidden="true" />
        <div className="settings-overview__identity"><strong>AgentMux</strong><p>Configure your agents, tools<br />and workspace.</p></div>
      </div>
      {notice ? <p className="settings-target-issue" role="status" data-settings-target-issue>{notice}</p> : null}
      <section className="settings-overview__shortcuts" aria-label="Quick access">
        {shortcuts.map(item => {
          const Icon = item.icon
          return <button key={item.id} type="button" className="settings-overview__shortcut" data-settings-shortcut={item.id} data-settings-target={item.id} onClick={() => onOpen(item.id)}>
            <Icon size={20} aria-hidden="true" />
            <span><strong>{item.title}</strong><small>{summary(item, config)}</small></span>
            <ThemeNavigationDisclosureIcon size={14} aria-hidden="true" />
          </button>
        })}
      </section>
      <div className="settings-overview__directory-heading"><h3>All settings</h3>
        <div className="settings-domain-index" role="group" aria-label="Jump to a settings domain">
          {groups.filter(group => group.startsDomain).map(group =>
            <button type="button" key={group.domain} onClick={() => visitGroup(group.id)}>{group.domain}</button>)}
        </div>
      </div>
      <div className="settings-overview__groups" data-settings-directory>
        {domains.map(({ name, children }) => <div key={name} className="settings-overview__domain">
          {children.map((group, index) => <section key={group.id} tabIndex={-1} data-settings-group={group.id}
            data-settings-domain={group.startsDomain ? name : undefined} data-single={group.items.length !== 1 ? undefined
              : children[index - 1]?.items.length === 1 || children[index + 1]?.items.length === 1 ? 'shared' : 'alone'}
            className="settings-overview__group" aria-labelledby={`settings-overview-${group.id}`}>
            <header>
              {group.startsDomain && group.title !== name && <span className="settings-domain-label">{name}</span>}
              <h3 id={`settings-overview-${group.id}`} className="settings-group-heading"><SemanticIcon name={group.icon} size={16} aria-hidden="true" />{group.title}</h3>
              {group.items.length > 1 && <p>{group.description}</p>}
            </header>
            <div className="settings-overview__entries">
              {group.items.map(item => {
                const Icon = item.icon
                return <button key={item.id} type="button" className="settings-overview__entry"
                  aria-label={group.items.length === 1 ? [group.title, item.title === group.title ? null : item.title, item.savedSummary(config)].filter(Boolean).join(', ') : undefined}
                  title={item.compactSummary ? item.savedSummary(config) : item.description}
                  data-settings-section={item.id} data-settings-target={item.id} onClick={() => onOpen(item.id)}>
                  {group.items.length > 1 && <Icon size={16} aria-hidden="true" />}
                  {item.title === group.title
                    ? <span className="settings-overview__entry-label"><strong>{item.savedSummary(config)}</strong></span>
                    : <>
                      <span className="settings-overview__entry-label">{item.branch && <small className="settings-branch">{item.branch}</small>}<strong>{item.title}</strong></span>
                      <span className="settings-overview__summary">{summary(item, config)}</span>
                    </>}
                  <ThemeNavigationDisclosureIcon size={14} aria-hidden="true" />
                </button>
              })}
            </div>
          </section>)}
        </div>)}
      </div>
    </div>
  )
}
