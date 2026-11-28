import { parsePostureSet, type PostureChoice, type PostureSet } from '@agentmux/core/agent-posture'

export type MobilePostureIntent = { runtimeId: string; request: PostureSet }

export function mobilePostureSelectionKey(runtimeId: string, hostId: string, sessionId: string, runId: string, choice: Omit<PostureChoice, 'expectedControlDigest'>): string {
  return JSON.stringify([runtimeId, hostId, sessionId, runId, choice.providerId, choice.controlId, choice.modeId])
}

export function mobilePostureIntentKey({ runtimeId, request }: MobilePostureIntent): string {
  const { target } = request
  return mobilePostureSelectionKey(runtimeId, target.hostId, target.agentSessionId, target.expectedRun.runId,
    { ...request, providerId: target.providerId })
}

export function parseMobilePostureIntent(value: unknown): MobilePostureIntent {
  const item = value as Partial<MobilePostureIntent> | null
  if (!item || Object.keys(item).length !== 2 || typeof item.runtimeId !== 'string' || !item.runtimeId.trim()) {
    throw new Error('这条原姿态操作记录无法读取，原数据仍保留。')
  }
  return { runtimeId: item.runtimeId, request: parsePostureSet(item.request) }
}
