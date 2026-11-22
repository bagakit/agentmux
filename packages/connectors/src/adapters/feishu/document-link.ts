import type { ConnectionConfig } from '@agentmux/core/connections'

export function feishuPreviewAccounts({ domain, issuer }: ConnectionConfig['application']): string | null {
  if (issuer !== undefined) return null
  if (domain === 'open.feishu.cn') return 'https://accounts.feishu.cn'
  if (domain === 'open.larksuite.com') return 'https://accounts.larksuite.com'
  return null
}

function feishuDocumentLink(url: string, domain: string): { type: 'docx' | 'wiki'; token: string } | null {
  const target = URL.parse(url)
  if (!target || target.protocol !== 'https:' || target.port || target.username || target.password) return null
  const hostname = target.hostname
  if (domain === 'open.feishu.cn') {
    if (!/^[a-z0-9-]+\.(?:feishu\.cn|larkoffice\.com)$/u.test(hostname)) return null
  } else if (domain === 'open.larksuite.com') {
    if (!/^[a-z0-9-]+\.larksuite\.com$/u.test(hostname)) return null
  } else return null
  const path = /^\/(docx|wiki)\/([A-Za-z0-9]{1,128})\/?$/u.exec(target.pathname)
  return path ? { type: path[1] === 'wiki' ? 'wiki' : 'docx', token: path[2]! } : null
}

export const feishuDocumentPreview = {
  adapterId: 'feishu',
  supports: (application: ConnectionConfig['application']) => feishuPreviewAccounts(application) !== null,
  target: feishuDocumentLink
}
