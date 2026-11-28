import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'
import type { AgentInputSubmissionReceipt } from './agent-input-wait.js'

/** Original journal membership, independent of later dispatch or capture. */
export type AgentInputJournalCut = { queueId: string; incarnation: string; sequence: number }
export type AgentInputSubmissionObservation = Pick<AgentInputSubmissionReceipt, 'status' | 'observation'> & {
  imageDelivery?: 'file-references'
  unavailableImage?: number
}

export function projectAgentInputSubmissionObservation(receipt: AgentInputSubmissionReceipt): AgentInputSubmissionObservation {
  const { status, observation } = receipt
  const imageDelivery = receipt.admission?.admission?.intent?.imageDelivery
  const waiting = receipt.control.waiting
  const failure = waiting && 'failure' in waiting ? waiting.failure : undefined
  const ordinal = Number(failure?.detail)
  const unavailableImage = status === 'waiting' && failure?.code === 'AGENT_PROMPT_IMAGE_UNAVAILABLE' &&
    failure.controlFailure?.disposition === 'not_applied' && failure.controlFailure.confirmedInputBytes === 0 &&
    Number.isSafeInteger(ordinal) && ordinal > 0 ? ordinal : undefined
  return { status, observation, ...((status === 'admitted' || status === 'terminal-confirmed') && imageDelivery ? { imageDelivery } : {}),
    ...(unavailableImage === undefined ? {} : { unavailableImage }) }
}

export function parseAgentInputJournalCut(value: unknown): AgentInputJournalCut {
  const p = rpcRecord(value, ['queueId', 'incarnation', 'sequence'], 'INVALID_AGENT_INPUT_READ')
  if (typeof p.queueId !== 'string' || !p.queueId.trim() || /[\0\r\n]/u.test(p.queueId) ||
      typeof p.incarnation !== 'string' || !p.incarnation.trim() || /[\0\r\n]/u.test(p.incarnation) ||
      !Number.isSafeInteger(p.sequence) || (p.sequence as number) < 0) throw new AgentMuxError(
    'The original input journal position is invalid.', 'INVALID_AGENT_INPUT_READ')
  return { queueId: p.queueId, incarnation: p.incarnation, sequence: p.sequence as number }
}

export function parseAgentInputSubmissionObservation(value: unknown): AgentInputSubmissionObservation {
  const p = rpcRecord(value, ['status', 'observation', 'imageDelivery', 'unavailableImage'], 'INVALID_AGENT_INPUT_READ')
  if (!['waiting', 'stopped', 'terminal-confirmed', 'admitted', 'launch-carried', 'not-applied', 'unknown'].includes(p.status as string) ||
      !['owned', 'rejoin-needed', 'closed'].includes(p.observation as string) ||
      (p.imageDelivery !== undefined && (p.imageDelivery !== 'file-references' || p.status !== 'admitted' && p.status !== 'terminal-confirmed')) ||
      (p.unavailableImage !== undefined && (p.status !== 'waiting' || !Number.isSafeInteger(p.unavailableImage) || (p.unavailableImage as number) < 1))) throw new AgentMuxError(
    'The original input observation is invalid.', 'INVALID_AGENT_INPUT_READ')
  return p as AgentInputSubmissionObservation
}
