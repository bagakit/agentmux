import type { ComponentType } from 'react'
import type { IconAnimation, SemanticIconId } from '@agentmux/client-ui/icons'
import type { AppConfig } from '../../../../shared/contracts'
import type { SettingsNavigationRequest } from '../SettingsNavigation'
import type { SettingsPageId } from './settings-modules'
import type { ConnectionApplication } from '@agentmux/core/connections'

export type ChannelEntry = { section: SettingsPageId; adapterId: string; title: string; domains: readonly string[]; icon: ComponentType<{ size?: number | undefined }> }
export type ChannelPresentation = { section: SettingsPageId; title: string; icon: ComponentType<{ size?: number | undefined }> }

export type SettingsDetailHeading = {
  title: string
  description?: string | undefined
  backLabel: string
  onBack(): void
  focusTitle?: boolean | undefined
}

export type SettingsDetailHeadingChange = (heading: SettingsDetailHeading | null) => void

// Domains order groups. Disclosure is local to navigation, edits stay with the page.
export const SETTINGS_GROUPS = [
  { domain: 'Preferences', id: 'preferences', icon: 'object.settings-preferences', title: 'Preferences', description: 'Everyday defaults, shortcuts and local diagnostics.' },
  { domain: 'User Interface', id: 'messages', icon: 'object.settings-message-tool', title: 'Messages', description: 'Compose, read and reuse instructions.' },
  { domain: 'User Interface', id: 'capsule', icon: 'object.capsule', title: 'Capsule', description: 'Host generated pages and choose how they run.' },
  { domain: 'User Interface', id: 'toolkit', icon: 'object.settings-mods', title: 'Extensions', description: 'Tools that extend your workspace.' },
  { domain: 'User Interface', id: 'mobile', icon: 'object.mobile-access', title: 'Mobile', description: 'Use your workbench on your phone.' },
  { domain: 'Agent', id: 'agents', icon: 'object.settings-agents', title: 'Agent', description: 'CLI runtime, recovery, communication and derived actions.' },
  { domain: 'Organization', id: 'human-context', icon: 'object.human', title: 'Human', description: 'Your identity, personal sources and sharing permissions.' },
  { domain: 'Organization', id: 'mote', icon: 'object.mote', title: 'Mote', description: 'Collaborators, their Threads and the context they receive.' },
  { domain: 'Organization', id: 'connectors', icon: 'object.settings-channels', title: 'Connectors', description: 'Connect bots and personal accounts separately.' },
  { domain: 'Attention Operations', id: 'work', icon: 'object.settings-work', title: 'Attention Operations', description: 'Focus attention, explore sources, pursue goals and revisit notes.' },
  { domain: 'Infra', id: 'space', icon: 'navigation.space', title: 'Space', description: 'Work by project, worktree or topic.' },
  { domain: 'Infra', id: 'browser-use', icon: 'object.settings-browser-use', title: 'Browser', description: 'Pages, profiles and Agent controls.' },
  { domain: 'Infra', id: 'automation', icon: 'object.automation', title: 'Automation', description: 'Schedule, trigger, continue and follow up.' },
  { domain: 'Infra', id: 'cluster', icon: 'object.settings-cluster', title: 'Cluster', description: 'Connect machines and share resources.' }
] as const satisfies readonly { domain: string; id: string; icon: SemanticIconId; title: string; description: string }[]

export type SettingsPaneProps = {
  config: AppConfig
  onClose: () => void
  onReturnToEdit?: (() => void) | undefined
  active: boolean
  onNavigate(section: SettingsPageId | SettingsNavigationRequest, field?: string, hostId?: string): void
  onSubpageChange?: ((field: string | undefined) => void) | undefined
  executorId?: string | undefined
  toolId?: string | undefined
  navigationRequest?: SettingsNavigationRequest | undefined
  preserveInput?: boolean | undefined
}

/** A source contribution; editors and save semantics stay with their feature. */
export type SettingsSearchTarget = {
  id: string
  title: string
  description?: string
  keywords?: string
  kind?: 'field' | 'action' | 'info'
  /** Also offer this exact target in the editor's local index, in declaration order. */
  onThisPage?: true
}

type SettingsPlacement =
  | { group: Exclude<typeof SETTINGS_GROUPS[number]['id'], 'connectors'>; connectorIdentity?: never }
  | { group: 'connectors'; connectorIdentity: 'agent' | 'human'; archetype: 'library' }
  | { group: 'connectors'; connectorIdentity: 'human'; archetype: 'console' }
  | {
      group: 'connectors'
      connectorIdentity: 'agent'
      archetype: 'console'
      /** Only Agent applications participate in bot setup and conversation routing. */
      channel: { adapterId: string; domains: readonly { domain: string; title: string }[]; icon: ComponentType<{ size?: number | undefined }> }
    }

export type SettingsModule = SettingsPlacement & {
  id: string
  /** The page's editing model; presentation analysis never changes its save owner. */
  archetype: 'preference' | 'library' | 'console' | 'reference'
  wideContent?: true
  title: string
  description: string
  keywords: string
  searchTargets?: readonly SettingsSearchTarget[]
  /** Optional context within a group, shared by all navigation and search surfaces. */
  branch?: string
  /** A view switch reported by the pane, never a scroll destination. */
  subpages?: readonly { field: string; title: string; description?: string }[]
  icon: ComponentType<{ size?: number | undefined; animation?: IconAnimation | undefined }>
  /** This module's authored icon supports a finite navigation-selection gesture. */
  selectionAnimation?: boolean
  /** Optional ordered shortcut on Overview; the original editor remains the destination. */
  overviewShortcut?: number
  savedSummary(config: AppConfig): string
  compactSummary?(config: AppConfig): string
  Pane: ComponentType<SettingsPaneProps>
}

export type SettingsNavGroup<Module extends SettingsModule = SettingsModule> =
  typeof SETTINGS_GROUPS[number] & { items: Module[]; startsDomain: boolean }

/** Keep a domain's heading, disclosure and divider scoped to the same visible children. */
export function settingsDomains<M extends SettingsModule>(groups: readonly SettingsNavGroup<M>[]) {
  const domains = new Map<string, SettingsNavGroup<M>[]>()
  for (const group of groups) {
    const children = domains.get(group.domain)
    if (children) children.push(group)
    else domains.set(group.domain, [group])
  }
  return Array.from(domains, ([name, children]) => ({ name, children }))
}

/** All navigation surfaces derive from the same compiled contributions. */
export function createSettingsCatalog<const Modules extends readonly SettingsModule[]>(modules: Modules) {
  const orderedModules: Modules[number][] = SETTINGS_GROUPS.flatMap((group) =>
    modules.filter((module) => module.group === group.id)
  )

  // Every platform keeps its direct address and editor. Only its identity owns a navigation row.
  const libraries: Modules[number][] = orderedModules.filter(item => item.connectorIdentity && item.archetype === 'library')
  function connectorLibrary(module: SettingsModule) {
    return module.connectorIdentity && module.archetype === 'console'
      ? libraries.find(item => item.connectorIdentity === module.connectorIdentity)
      : undefined
  }

  function category(module: SettingsModule) {
    const group = SETTINGS_GROUPS.find(candidate => candidate.id === module.group)!
    const branch = connectorLibrary(module)?.title ?? module.branch
    return [group.domain, group.title === group.domain || group.title === module.title ? null : group.title, branch].filter(Boolean).join(' / ')
  }

  function searchResults(query: string) {
    const normalized = query.trim().toLowerCase()
    if (!normalized) return []
    return orderedModules.flatMap(module => {
      const path = category(module)
      const title = module.title.toLowerCase()
      const subpage = module.subpages?.find(page => page.title.toLowerCase() === normalized)
      // A matching subpage is already the section action, never a second scroll target.
      const targets = (module.searchTargets ?? []).filter(target => target.id !== subpage?.field &&
        (title.includes(normalized) || targetText(target).includes(normalized)))
      if (!subpage && !targets.length &&
        !`${path} ${module.title} ${module.description} ${module.keywords}`.toLowerCase().includes(normalized) &&
        !module.subpages?.some(page => page.title.toLowerCase().includes(normalized))) return []
      return [{ category: path, module, subpage, targets }]
    }).sort((left, right) => Number(!!right.subpage || right.module.title.toLowerCase() === normalized)
      - Number(!!left.subpage || left.module.title.toLowerCase() === normalized))
  }

  function visibleSections(query: string, results = searchResults(query)): Modules[number][] {
    const matches = query.trim() ? results.map(result => result.module) : orderedModules
    const visible = new Set(matches.map(module => connectorLibrary(module) ?? module))
    return orderedModules.filter(module => visible.has(module))
  }

  function navigation(query: string) {
    const results = searchResults(query)
    const visible = visibleSections(query, results)
    let previous: string | undefined
    const groups: SettingsNavGroup<Modules[number]>[] = SETTINGS_GROUPS.flatMap((group) => {
      const items = visible.filter((module) => module.group === group.id)
      const startsDomain = previous !== group.domain
      if (items.length) previous = group.domain
      return items.length === 0 ? [] : [{ ...group, items, startsDomain }]
    })
    return { groups, results }
  }

  const agentPlatforms = orderedModules.flatMap(module => module.connectorIdentity === 'agent' && module.archetype === 'console'
    ? [{ id: module.id as SettingsPageId, title: module.title, channel: module.channel, icon: module.icon,
      description: module.description, keywords: module.keywords }] : [])

  function channelPresentation(application: ConnectionApplication, adapterId?: string): ChannelPresentation | null {
    const matches = agentPlatforms.flatMap(({ id: section, channel }) => adapterId === undefined || channel.adapterId === adapterId
      ? channel.domains.filter(item => item.domain === application.domain).map(item => ({ section, title: item.title, icon: channel.icon })) : [])
    return matches.length === 1 ? matches[0]! : null
  }
  const channelEntries: ChannelEntry[] = agentPlatforms.map(({ id: section, title, channel }) =>
    ({ section, title, adapterId: channel.adapterId, domains: channel.domains.map(item => item.domain), icon: channel.icon }))
  const pageLinks = new Map(orderedModules.flatMap(module => {
    const links = module.searchTargets?.filter(target => target.onThisPage)
    return links?.length ? [[module.id, links] as const] : []
  }))
  return { pageLinks, navigation, searchResults, category, connectorLibrary, agentPlatforms, channelPresentation, channelEntries,
    visibleSections: (query: string) => visibleSections(query),
    navGroups: (query: string) => navigation(query).groups }
}

function targetText(target: SettingsSearchTarget): string {
  return `${target.title} ${target.description ?? ''} ${target.keywords ?? ''}`.toLowerCase()
}
