import type { MobileConversationClient } from './mobile-conversation-client'
import { parseMoteDialogueIdentity, parseMoteDialogueResult, sameMoteDialogue,
  type MoteDialogueIdentity, type MoteDialogueInputInspection, type MoteMainSnapshot } from '@agentmux/core/mote-dialogue'
import { parseMoteDefaultConversation, parseMotePreferencesTarget, sameMotePreferencesTarget,
  type MoteDefaultConversation, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import type { AgentInputSubmit } from '@agentmux/core'
import type { PromptAttempt, PromptWaitControl } from './local-drafts'

export function promptWaitControl(original: PromptAttempt): PromptWaitControl {
  return original.manualInput ?? original.mainThread ?? {}
}

export type MobileMoteRolloverQuery = { decision: import('@agentmux/core/mote-dialogue').MoteMainRolloverDecision; prompt: string; draft: string;
  textSource?: { key: string; recordId: string | null }; confirm(result: import('@agentmux/core/mote-dialogue').MoteMainSetupResult): Promise<void> }

/** Original user navigation and observed role facts, never client-owned main authority. */
export type MobileMoteMainInput = { target: MotePreferencesTarget; identity: MoteDialogueIdentity; expectedRoleRevision: string; reference: MoteDefaultConversation }
function failure(message: string): never { throw Object.assign(new Error(message), { code: 'MOTE_MAIN_INPUT_UNCONFIRMED' }) }
export function parseMobileMoteMainInput(value: unknown): MobileMoteMainInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return failure('主对话输入的来源无法确认。')
  const p = value as Record<string, unknown>
  if (Object.keys(p).length !== 4 || !['target', 'identity', 'expectedRoleRevision', 'reference'].every(key => Object.hasOwn(p, key)) ||
    typeof p.expectedRoleRevision !== 'string' || !p.expectedRoleRevision.trim() || /[\0\r\n]/u.test(p.expectedRoleRevision)) return failure('主角色版本无法确认。')
  const target = parseMotePreferencesTarget(p.target), identity = parseMoteDialogueIdentity(p.identity), reference = parseMoteDefaultConversation(p.reference)
  if (identity.hostId !== target.expectedResource.hostId) return failure('主对话和资料不在同一台 Mac 上。')
  return structuredClone({ target, identity, reference, expectedRoleRevision: p.expectedRoleRevision })
}
export function observedMobileMoteMain(snapshot: MoteMainSnapshot | undefined, target: MotePreferencesTarget | undefined,
  agentSessionId: string | null): MobileMoteMainInput | undefined {
  if (!agentSessionId || !snapshot?.identity || !snapshot.current || !snapshot.roleRevision || !target || !sameMotePreferencesTarget(target, snapshot.target) || snapshot.current.sessionId !== agentSessionId) return
  // The input producer verifies the exact typed Host/SID before intake. A known
  // wrong Host cannot turn this logical-main request into a generic Agent send.
  return parseMobileMoteMainInput({ target, identity: snapshot.identity, expectedRoleRevision: snapshot.roleRevision, reference: snapshot.current })
}
/** Missing or changed observations cannot rewrite an already selected Discussion
 * as a direct Agent intent. Core still qualifies this original role at intake. */
export function retainMobileMoteMain(previous: MobileMoteMainInput | undefined, snapshot: MoteMainSnapshot | undefined,
  target: MotePreferencesTarget | undefined, agentSessionId: string | null): MobileMoteMainInput | undefined {
  return observedMobileMoteMain(snapshot, target, agentSessionId) ?? (previous && target &&
    sameMotePreferencesTarget(previous.target, target) && previous.reference.sessionId === agentSessionId ? previous : undefined)
}
/** A known new Main cannot silently turn a logical Discussion input into a generic old-Agent send. */
export function mobileMoteMainInputIssue(snapshot: MoteMainSnapshot | undefined, target: MotePreferencesTarget | undefined,
  agentSessionId: string | null, unavailable: boolean): string | undefined {
  if (!target || !agentSessionId || unavailable || snapshot?.status !== 'ready' || !sameMotePreferencesTarget(target, snapshot.target)) return
  if (!snapshot.current || snapshot.current.sessionId !== agentSessionId)
    return '主 Agent 已更换或解除绑定。可以返回当前主对话，或从 Threads 选择之前的 Agent 继续。'
}
function originalInspection(value: MoteDialogueInputInspection, source: MobileMoteMainInput, input: { operationId: string; agentSessionId: string; expectedRun: { runId: string } }) {
  const route = value.route
  if (!route) return value
  if (!sameMoteDialogue(route.identity, source.identity) || route.roleRevision !== source.expectedRoleRevision ||
    route.operationId !== input.operationId || route.key.kind !== 'prompt' || route.key.agentSessionId !== input.agentSessionId || route.key.expectedRun.runId !== input.expectedRun.runId ||
    Object.keys(source.reference).some(key => source.reference[key as keyof MoteDefaultConversation] !== route.reference[key as keyof MoteDefaultConversation])) {
    return failure('确认结果不属于这条主对话消息，没有改发。')
  }
  return value
}
export async function submitMobileMoteMain(client: MobileConversationClient, source: MobileMoteMainInput, input: Parameters<NonNullable<MobileConversationClient['submitAgentPrompt']>>[0]) {
  if (!client.forwardRpc) return failure('主对话暂时不能发送。')
  const { authorHuman: _human, agentMuxNote: _note, ...original } = input
  const params = { target: source.target, expectedRoleRevision: source.expectedRoleRevision, input: { ...original, moteGuidance: true as const } as AgentInputSubmit }
  const result = parseMoteDialogueResult('space.mote.dialogue.input.submit', await client.forwardRpc('space.mote.dialogue.input.submit', params), params)
  return originalInspection(result, source, input)
}
export async function inspectMobileMoteMain(client: MobileConversationClient, source: MobileMoteMainInput,
  input: { operationId: string; agentSessionId: string; expectedRun: { runId: string } }) {
  if (!client.forwardRpc) return failure('主对话暂时不能核对。')
  const params = { target: source.target, operationId: input.operationId }
  return originalInspection(parseMoteDialogueResult('space.mote.dialogue.input.inspect', await client.forwardRpc('space.mote.dialogue.input.inspect', params), params), source, input)
}
