import type { ConnectionHostingTarget, HostConfig } from '../../../shared/contracts'
import { createContext } from 'react'
import type { HumanSource } from '@agentmux/core'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import type { ConnectionApplication, ConnectionConfig, ConnectionSetupEnrollmentSource } from '@agentmux/core/connections'
import type { ChannelEntry, ChannelPresentation } from './settings/settings-catalog'
import type { SettingsPageId } from './SettingsPanel'

export type BotSettingsOrigin = { hostingTarget: ConnectionHostingTarget; connection: Pick<ConnectionConfig, 'connectionId' | 'adapterId' | 'application'> }
export type ChannelSettingsOrigin = { hostingTarget?: ConnectionHostingTarget | null; sessionId: string; hostId: string; agentSessionId: string; connection: Pick<ConnectionConfig, 'connectionId' | 'adapterId' | 'application'> }
export type MoteConnectionSettingsOrigin = { hostingTarget?: ConnectionHostingTarget | null; target: MotePreferencesTarget | null; topicId: string; moteName: string; connection?: Pick<ConnectionConfig, 'connectionId' | 'adapterId' | 'application'> | undefined; section?: SettingsPageId | undefined; connect?: true | undefined; setup?: { connectionId: string; source: ConnectionSetupEnrollmentSource } | undefined }
export type SettingsNavigationRequest = {
  section: SettingsPageId
  field?: string | undefined
  executorId?: string | undefined
  toolId?: string | undefined
  hostId?: string | undefined
  publicSectionId?: 'hosts' | undefined
  humanAccountId?: string | undefined
  humanAccountFile?: true | undefined
  humanSource?: Pick<HumanSource, 'source' | 'retention' | 'displayName'> | undefined
  humanSources?: readonly Pick<HumanSource, 'source' | 'retention' | 'displayName'>[] | undefined
  botOrigin?: BotSettingsOrigin | undefined
  channelOrigin?: ChannelSettingsOrigin | undefined
  moteConnectionOrigin?: MoteConnectionSettingsOrigin | undefined
}
export const separateNodePublicationPrefix = 'separate-node-publication:'
export const separateGatewayPrefix = 'mesh-separate-gateway:'
export const meshDomainSettingsPrefix = 'mesh-domain:'
export const meshAddNetworkField = 'mesh-join-network'

export function meshDomainSettingsField(domain: string, separateRuntimeId?: string | null) {
  return meshDomainSettingsPrefix + JSON.stringify([domain, separateRuntimeId ?? null])
}

export function meshDomainSettingsTarget(field?: string): { domain: string; separateRuntimeId?: string } | undefined {
  if (!field?.startsWith(meshDomainSettingsPrefix)) return
  try {
    const value = JSON.parse(field.slice(meshDomainSettingsPrefix.length)) as unknown
    if (Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && value[0] &&
      (value[1] === null || typeof value[1] === 'string' && value[1]))
      return { domain: value[0], ...(value[1] === null ? {} : { separateRuntimeId: value[1] }) }
  } catch { /* An incomplete field does not identify a Mesh domain. */ }
}

export function gatewaySettingsField(separateRuntimeId?: string | null) {
  return separateRuntimeId ? separateGatewayPrefix + separateRuntimeId : 'mesh-configuration'
}

export function separateNodeRuntime(field?: string) {
  for (const prefix of [separateNodePublicationPrefix, separateGatewayPrefix]) {
    if (field?.startsWith(prefix)) return field.slice(prefix.length)
  }
}

/** Stable addresses follow the current editor and preserve the exact requested Host. */
export function normalizeSettingsNavigationRequest(request: SettingsNavigationRequest, hosts: readonly Pick<HostConfig, 'id' | 'kind'>[]): SettingsNavigationRequest {
  const { section, field, hostId } = request
  if (section === 'survey' && field === 'default-browser') return { ...request, section: 'browser' }
  if (section !== 'hosts' && section !== 'network-node') return request
  if (field === 'incoming') {
    const locals = hosts.filter(host => host.kind === 'local')
    const localId = hostId ?? (locals.length === 1 ? locals[0]?.id : undefined)
    return { ...request, section: 'network-node', hostId: localId }
  }
  if (section === 'network-node') return request
  if (field === 'mesh-join' || field === meshAddNetworkField) return { ...request, section: 'remote-execution' }
  if (field === 'mesh-configuration' || field === 'mesh-link' || field === 'mesh-device-approval' || field?.startsWith(meshDomainSettingsPrefix)) return { ...request, section: 'network-node' }
  if (field === 'mesh-machines') return { ...request, section: 'devices', hostId: undefined }
  if (field === 'mesh-paths' || (!field && hostId === undefined)) return request
  return { ...request, section: 'network-node', field: field ?? 'connection' }
}

/** App owns the route; deep controls only request the existing settings surface. */
export const SettingsNavigation = createContext<{ open(section: SettingsPageId, executorId?: string, field?: string, hostId?: string): void; openToolkit(toolId: string): void; openHost(hostId: string): void; openHostExecutors?(hostId: string): void; openChannel(origin: ChannelSettingsOrigin): void; channelEntries: readonly ChannelEntry[]; channelPresentation(application: ConnectionApplication, adapterId?: string): ChannelPresentation | null; openMoteConnection(origin: MoteConnectionSettingsOrigin): void; chooseAgent(): void } | null>(null)
