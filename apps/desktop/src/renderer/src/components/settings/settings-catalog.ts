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

export const SETTINGS_GROUPS = [
  { id: 'preferences', icon: 'object.settings-preferences', title: 'Preferences', description: 'Appearance, notifications and everyday defaults.' },
  { id: 'cluster', icon: 'object.settings-cluster', title: 'Cluster', description: 'Connect your devices, publish resources and work across machines.' },
  { id: 'agents', icon: 'object.settings-agents', title: 'Agents', description: 'Agent CLIs, derived actions and session recovery.' },
  { id: 'mote', icon: 'object.mote', title: 'Mote', description: 'Your collaborators, their Threads, and how they grow.' },
  { id: 'work', icon: 'object.settings-work', title: 'Work', description: 'Organize work, focus attention and pursue goals.' },
  { id: 'know', icon: 'object.settings-know', title: 'Know', description: 'Explore sources and keep notes.' },
  { id: 'browser-use', icon: 'object.settings-browser-use', title: 'Browser use', description: 'Browsing and Agent interaction.' },
  { id: 'messages', icon: 'object.settings-message-tool', title: 'Messages', description: 'Input, conversation views, Agent messages and prompts.' },
  { id: 'automation', icon: 'object.automation', title: 'Automation', description: 'Time and event triggers, progress, recovery and follow-up.' },
  { id: 'connectors', icon: 'object.settings-channels', title: 'Connectors', description: 'Connect your agents and your own accounts.' },
  { id: 'human-context', icon: 'object.human-context', title: 'Human Context', description: 'Your profile, sources and sharing permissions.' },
  { id: 'mote-context', icon: 'object.mote-main', title: 'Mote Context', description: 'What each Mote can read and has reviewed.' },
  { id: 'toolkit', icon: 'object.settings-mods', title: 'Mods', description: 'Tools that extend your workspace.' }
] as const satisfies readonly { id: string; icon: SemanticIconId; title: string; description: string }[]

export type SettingsPaneProps = {
  config: AppConfig
  onClose: () => void
  onReturnToEdit?: (() => void) | undefined
  active: boolean
  onNavigate(section: SettingsPageId, field?: string, hostId?: string): void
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
}

type SettingsPlacement =
  | { group: Exclude<typeof SETTINGS_GROUPS[number]['id'], 'connectors'>; connectorIdentity?: never }
  | { group: 'connectors'; connectorIdentity: 'human' }
  | {
      group: 'connectors'
      connectorIdentity: 'agent'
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
  subpages?: readonly { field: string; title: string; description?: string }[]
  icon: ComponentType<{ size?: number | undefined; animation?: IconAnimation | undefined }>
  /** This module's authored icon supports a finite navigation-selection gesture. */
  selectionAnimation?: boolean
  /** Optional ordered shortcut on Overview; the original editor remains the destination. */
  overviewShortcut?: number
  savedSummary(config: AppConfig): string
  Pane: ComponentType<SettingsPaneProps>
}

export type SettingsNavGroup<Module extends SettingsModule = SettingsModule> =
  typeof SETTINGS_GROUPS[number] & { items: Module[] }

const CONNECTOR_GROUPS = {
  agent: { title: 'Agent Connectors', icon: 'object.agent' },
  human: { title: 'Human Connectors', icon: 'object.human' }
} as const

/** The first visible platform for each identity introduces its section, also during search. */
export function connectorHeading(item: SettingsModule, previous?: SettingsModule) {
  return item.connectorIdentity && item.connectorIdentity !== previous?.connectorIdentity
    ? CONNECTOR_GROUPS[item.connectorIdentity] : undefined
}

export function connectorLabel(item: SettingsModule) {
  return item.connectorIdentity ? `${item.title} · ${CONNECTOR_GROUPS[item.connectorIdentity].title}` : undefined
}

export function settingsCategory(item: SettingsModule) {
  return connectorHeading(item)?.title ?? SETTINGS_GROUPS.find(group => group.id === item.group)!.title
}

/** All navigation surfaces derive from the same compiled contributions. */
export function createSettingsCatalog<const Modules extends readonly SettingsModule[]>(modules: Modules) {
  const orderedModules = SETTINGS_GROUPS.flatMap((group) =>
    modules.filter((module) => module.group === group.id)
  )

  function visibleSections(query: string): Modules[number][] {
    const normalized = query.trim().toLowerCase()
    if (!normalized) return [...orderedModules]
    return orderedModules.filter((module) =>
      `${settingsCategory(module)} ${module.title} ${module.description} ${module.keywords}`.toLowerCase().includes(normalized)
      || (module as SettingsModule).searchTargets?.some(target => targetText(target).includes(normalized))
    )
  }

  function searchResults(query: string) {
    const normalized = query.trim().toLowerCase()
    if (!normalized) return []
    return visibleSections(query).map(module => ({
      module,
      targets: ((module as SettingsModule).searchTargets ?? []).filter(target =>
        module.title.toLowerCase().includes(normalized) || targetText(target).includes(normalized))
    }))
  }

  function navGroups(query: string): SettingsNavGroup<Modules[number]>[] {
    const visible = visibleSections(query)
    return SETTINGS_GROUPS.flatMap((group) => {
      const items = visible.filter((module) => module.group === group.id)
      return items.length === 0 ? [] : [{ ...group, items }]
    })
  }

  const agents = orderedModules.flatMap(module => module.connectorIdentity === 'agent'
    ? [{ section: module.id as SettingsPageId, title: module.title, channel: module.channel }] : [])

  function channelPresentation(application: ConnectionApplication, adapterId?: string): ChannelPresentation | null {
    const matches = agents.flatMap(({ section, channel }) => adapterId === undefined || channel.adapterId === adapterId
      ? channel.domains.filter(item => item.domain === application.domain).map(item => ({ section, title: item.title, icon: channel.icon })) : [])
    return matches.length === 1 ? matches[0]! : null
  }
  const channelEntries: ChannelEntry[] = agents.map(({ section, title, channel }) =>
    ({ section, title, adapterId: channel.adapterId, domains: channel.domains.map(item => item.domain), icon: channel.icon }))
  return { visibleSections, navGroups, searchResults, channelPresentation, channelEntries }
}

function targetText(target: SettingsSearchTarget): string {
  return `${target.title} ${target.description ?? ''} ${target.keywords ?? ''}`.toLowerCase()
}
