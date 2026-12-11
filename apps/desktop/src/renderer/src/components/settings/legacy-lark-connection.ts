import { sameConnectionApplication, type ConnectionConfig, type ConnectionConfigureInput, type ConnectionRecord } from '@agentmux/core/connections'
import type { ManualConnectionIntent } from '../../lib/manual-connection-intent'
import type { ConnectionHostingTarget } from '../../../../shared/contracts'
import { configValuesEqual } from '../../../../shared/config-edit'

export const larkDomains = [
  { domain: 'open.feishu.cn', title: 'Feishu' },
  { domain: 'open.larksuite.com', title: 'Lark' }
] as const

/** Early Desktop versions saved "lark" for both domains. It is a distinct
 * stored identity, never a routing alias for the registered feishu adapter. */
export function isLegacyLarkConnection({ adapterId, application }: Pick<ConnectionConfig, 'adapterId' | 'application'>) {
  return adapterId === 'lark' && application.issuer === undefined && larkDomains.some(entry => entry.domain === application.domain)
}

/** A retained request is a draft, not proof of the current Host's record.
 * Only the same label edit may be continued. No credential path is involved. */
export function originalLegacyRecord(
  intent: ManualConnectionIntent | undefined, target: ConnectionHostingTarget | null,
  input: ConnectionConfigureInput, records: ConnectionRecord[]
): ConnectionRecord {
  const { connection } = input
  const draft = intent?.draft
  const original = records.find(record => record.config.connectionId === connection.connectionId)
  if (!intent || intent.channel !== 'lark' || !target || !configValuesEqual(intent.target, target) ||
      !configValuesEqual(intent.pending, input) || !draft || draft.view !== 'edit' ||
      draft.selectedAdapterId !== 'lark' || draft.selectedConnectionId !== connection.connectionId ||
      draft.domain !== connection.application.domain || draft.appId !== connection.application.appId ||
      draft.issuer !== connection.application.issuer || !isLegacyLarkConnection(connection) ||
      !original || original.config.adapterId !== connection.adapterId ||
      !sameConnectionApplication(original.config.application, connection.application)) {
    throw new Error('The original legacy record could not be confirmed. Check this save again on its original Host.')
  }
  return original
}

export function verifyLegacyRename(input: ConnectionConfigureInput, original: ConnectionRecord, name: string) {
  if (input.expectedRevision === null || original.revision !== input.expectedRevision || !name.trim() ||
      !configValuesEqual(input.connection, { ...original.config, label: name.trim() })) {
    throw new Error('The saved record or the requested change differs. Review the latest record before renaming it.')
  }
}
