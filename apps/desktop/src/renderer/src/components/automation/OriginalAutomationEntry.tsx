import { useMemo } from 'react'
import type { SpaceMountMemberTarget } from '../../../../shared/space-mount'
import { sourceMemberProgress } from '../../lib/source-member-tools'
import { api } from '../../lib/api'
import { AutomationEntry } from './AutomationEntry'

export function OriginalAutomationEntry({ member, metadata, onRefresh }: {
  member: SpaceMountMemberTarget
  metadata: { providerId: string; workspacePath: string } | undefined
  onRefresh: () => void
}) {
  const { expectedRun: _run, expectedAdmission, ...identity } = member.target
  const scope = JSON.stringify([member.hostId, identity, expectedAdmission])
  const original = useMemo(() => expectedAdmission && metadata ? sourceMemberProgress(api.spaceMounts,
    { hostId: member.hostId, target: { ...identity, kind: 'session', expectedAdmission } },
    { providerId: metadata.providerId, workspacePath: metadata.workspacePath }) : undefined,
  [scope, metadata?.providerId, metadata?.workspacePath])
  return <AutomationEntry key={scope} name={original?.label ?? identity.agentSessionId} source={{ scope, original, onRefresh }} />
}
