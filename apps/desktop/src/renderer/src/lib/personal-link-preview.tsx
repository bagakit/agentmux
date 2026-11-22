import { useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { PersonalLinkTitleContext, type PersonalLinkTitleReader } from '@agentmux/client-ui/platform'
import type { LinkPreviewInput, LinkPreviewIssue, LinkPreviewStatus } from '@agentmux/core/connections'
import { matchesDocumentLinkPreview, supportsDocumentLinkPreview } from '@agentmux/connectors/document-link-preview'
import type { ConnectionHostingTarget } from '../../../shared/contracts'
import { api } from './api'

let status: LinkPreviewStatus = { state: 'off' }
let route: Promise<ConnectionHostingTarget> | undefined
let observation = 0
let pendingChange: number | undefined
const watchers = new Set<() => void>()
const subscribe = (watch: () => void) => { watchers.add(watch); return () => { watchers.delete(watch) } }
const snapshot = () => status

export const usePersonalLinkPreviewStatus = () => useSyncExternalStore(subscribe, snapshot, snapshot)

export const linkPreviewIssue = (issue: LinkPreviewIssue): string => ({
  'application-unavailable': 'Choose an available, enabled app on this device.',
  'authorization-unavailable': 'Authorization could not be confirmed. Check the app’s published user permissions and try again.',
  'authorization-changed': 'The original authorization changed. Review it in the connector settings.',
  'authorization-expired': 'Authorization expired. Connect your account again.',
  'scope-missing': 'The required read-only metadata permission was not granted.',
  disabled: 'Document title previews are off.',
  unsupported: 'This document link is outside the authorized service.',
  'title-unavailable': 'The title is unavailable with the current account.'
})[issue]

function publish(value: LinkPreviewStatus) {
  if (JSON.stringify(value) === JSON.stringify(status)) return
  status = value
  for (const watch of watchers) watch()
}

async function localHost() {
  return await (route ??= api.connections.hostingTarget('local').catch(error => { route = undefined; throw error }))
}

export async function listLinkPreviewApplications(adapterId: string) {
  return (await api.connections.call('connection.ls', {}, await localHost())).connections
    .filter(({ config }) => config.adapterId === adapterId && supportsDocumentLinkPreview(config))
}

export async function managePersonalLinkPreview(input: Exclude<LinkPreviewInput, { action: 'read' }>) {
  const changesAuthorization = input.action !== 'status'
  // A passive observation must not supersede an explicit authorization change.
  if (!changesAuthorization && pendingChange !== undefined) return
  const order = ++observation
  if (changesAuthorization) pendingChange = order
  try {
    const result = await api.connections.call('connection.link-preview', input, await localHost())
    if (order === observation && result.state !== 'title' && result.state !== 'unavailable') publish(result)
  } catch (error) {
    if (order === observation) route = undefined
    if (changesAuthorization || order === observation) throw error
  } finally {
    if (pendingChange === order) pendingChange = undefined
  }
}

export function DesktopLinkTitleProvider({ children }: { children: ReactNode }) {
  const authorization = usePersonalLinkPreviewStatus()
  useEffect(() => {
    if (!__AGENTMUX_WEB_PREVIEW__) void managePersonalLinkPreview({ action: 'status' }).catch(() => {})
  }, [])
  useEffect(() => {
    if (authorization.state !== 'enabled') return
    const expire = () => { if (status === authorization) publish({ state: 'off', issue: 'authorization-expired' }) }
    const timer = setTimeout(expire, Math.max(0, authorization.expiresAt - Date.now()))
    const refresh = () => {
      void managePersonalLinkPreview({ action: 'status' }).catch(() => {
        if (status === authorization) publish({ state: 'off', issue: 'authorization-unavailable' })
      })
    }
    window.addEventListener('focus', refresh)
    return () => { clearTimeout(timer); window.removeEventListener('focus', refresh) }
  }, [authorization])
  const reader = useMemo<PersonalLinkTitleReader | undefined>(() => {
    if (authorization.state !== 'enabled') return undefined
    return {
      matches: url => matchesDocumentLinkPreview(url, authorization.domain),
      async read(url) {
        const id = authorization.authorizationId
        const unavailable = { issue: linkPreviewIssue('authorization-changed') }
        if (status !== authorization || Date.now() >= authorization.expiresAt) return unavailable
        const target = await localHost()
        if (status !== authorization) return unavailable
        const result = await api.connections.call('connection.link-preview', { action: 'read', authorizationId: id, url }, target)
        if (status !== authorization || Date.now() >= authorization.expiresAt) return unavailable
        if (result.state === 'title' && result.authorizationId === id && result.url === url) return { title: result.title }
        if (result.state === 'unavailable') {
          if (['disabled', 'authorization-changed', 'authorization-expired'].includes(result.issue)) publish({ state: 'off', issue: result.issue })
          return { issue: linkPreviewIssue(result.issue) }
        }
        return unavailable
      }
    }
  }, [authorization])
  return <PersonalLinkTitleContext.Provider value={reader}>{children}</PersonalLinkTitleContext.Provider>
}
