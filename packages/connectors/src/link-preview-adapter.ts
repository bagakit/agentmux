import type { ConnectionConfig, LinkPreviewIssue } from '@agentmux/core/connections'

export type DocumentLinkTarget = { type: string; token: string }
export type LinkPreviewChallenge = {
  deviceCode: string; verificationUrl: string; userCode: string; expiresAt: number; interval: number
}
export type LinkPreviewGrant = {
  token: string; account: string; tenant: string; expiresAt: number; scopes: readonly string[]
}
export interface LinkPreviewAdapter {
  target(url: string, domain: string): DocumentLinkTarget | null
  authorize(config: ConnectionConfig, credential: string, signal: AbortSignal): Promise<LinkPreviewChallenge | { issue: LinkPreviewIssue }>
  confirm(config: ConnectionConfig, credential: string, deviceCode: string, signal: AbortSignal):
    Promise<LinkPreviewGrant | { pending: true; slowDown?: boolean } | { issue: LinkPreviewIssue }>
  title(config: ConnectionConfig, grant: LinkPreviewGrant, target: DocumentLinkTarget, signal: AbortSignal):
    Promise<{ title: string } | { issue: LinkPreviewIssue }>
}
