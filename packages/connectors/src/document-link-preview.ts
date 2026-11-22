import type { ConnectionConfig } from '@agentmux/core/connections'
import { feishuDocumentPreview } from './adapters/feishu/document-link.js'

// Browser-safe rules for offering previews. The original Host still checks every read.
const adapters = [feishuDocumentPreview]

export function supportsDocumentLinkPreview(config: ConnectionConfig): boolean {
  return config.enabled && adapters.some(adapter => adapter.adapterId === config.adapterId && adapter.supports(config.application))
}

export function matchesDocumentLinkPreview(url: string, domain: string): boolean {
  return adapters.some(adapter => adapter.target(url, domain) !== null)
}
