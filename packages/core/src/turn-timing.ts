import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'

/** A response within a source-qualified turn. Missing observations are unknown.
 * The engine, stream and connection can overlap. Never sum them as phases. */
export type AgentResponseTiming = {
  turnStartedAt: number
  ordinal: number
  reportedAt: number
  outputTokens: number
  toolCalls: number
  /** Exact same native tool and input seen earlier in this turn. No claim of redundancy or authority. */
  repeatedToolCalls?: number
  /** Observed scheduled retries between usage receipts. Timeouts are a subset. */
  responseRetries?: number
  requestTimeoutRetries?: number
  /** Only the first response can carry the native turn's first-token time. */
  firstTokenMs?: number
  engineMs?: number
  generationMs?: number
  /** Previous tool result to the next preparation event, or turn start to initial preparation. */
  localResumeMs?: number
  preparationResumedMs?: number
  /** Preparation event to first identified output item. Includes any handshake. */
  firstOutputWaitMs?: number
  connectMs?: number
  /** First observed output item to the last output item recorded in this response. */
  outputWindowMs?: number
  /** First output to identified final item completion in the native event stream. */
  streamMs?: number
  /** Sum of disjoint reasoning item windows seen by the client. */
  reasoningObservedMs?: number
  /** Receive waits for the corresponding completion events only, overlapping item windows. */
  reasoningReceiveWaitMs?: number
  messageReceiveWaitMs?: number
  /** Union of paired tool intervals. Per-call dispatch/handler totals can overlap. */
  toolWallMs?: number
  toolDispatchMs?: number
  toolHandlerMs?: number
}
export type AgentTurnTiming = { truncated: boolean; responses: AgentResponseTiming[] }

const times = ['firstTokenMs', 'engineMs', 'generationMs', 'localResumeMs', 'preparationResumedMs',
  'reasoningObservedMs', 'reasoningReceiveWaitMs', 'messageReceiveWaitMs',
  'firstOutputWaitMs', 'connectMs', 'outputWindowMs', 'streamMs', 'toolWallMs', 'toolDispatchMs', 'toolHandlerMs'] as const
const details = ['repeatedToolCalls', 'reasoningObservedMs', 'reasoningReceiveWaitMs', 'messageReceiveWaitMs'] as const
const fields = ['turnStartedAt', 'ordinal', 'reportedAt', 'outputTokens', 'toolCalls', 'repeatedToolCalls', ...times]
const retries = ['responseRetries', 'requestTimeoutRetries'] as const
const retryFields = [...fields, ...retries]
const basicFields = fields.filter(key => !details.some(field => field === key))

/** A pre-extension reader has a strict allowlist. Keep its wire shape and byte budget. */
export function selectResponseTiming(response: AgentResponseTiming, detailed: boolean): AgentResponseTiming {
  const basic = { ...response }
  for (const field of retries) delete basic[field]
  if (!detailed) for (const field of details) delete basic[field]
  return basic
}
const valid = (n: unknown): n is number => typeof n === 'number' && n >= 0 && n <= Number.MAX_SAFE_INTEGER
const count = (n: unknown): n is number => valid(n) && Number.isSafeInteger(n)

/** Whitelist at both the Provider and wire boundaries. No raw identifiers or log fields. */
export function parseTurnTiming(value: unknown, limit: number, detailed: boolean | 'retries' = 'retries'): AgentTurnTiming {
  const bad = (): never => { throw new AgentMuxError('Invalid response timing observation.', 'CONTROL_PROTOCOL_ERROR') }
  const report = rpcRecord(value, ['truncated', 'responses'], 'CONTROL_PROTOCOL_ERROR')
  if (typeof report.truncated !== 'boolean' || !Array.isArray(report.responses) || report.responses.length > limit) return bad()
  let previous: AgentResponseTiming | undefined
  const responses = report.responses.map(entry => {
    const r = rpcRecord(entry, detailed === 'retries' ? retryFields : detailed ? fields : basicFields, 'CONTROL_PROTOCOL_ERROR')
    if (!count(r.turnStartedAt) || !count(r.ordinal) || !r.ordinal || !count(r.reportedAt) || r.reportedAt < r.turnStartedAt ||
        !count(r.outputTokens) || !count(r.toolCalls) || times.some(k => r[k] !== undefined && !valid(r[k]))) return bad()
    const item = r as AgentResponseTiming
    if (item.firstTokenMs !== undefined && (item.ordinal !== 1 || item.firstTokenMs > item.reportedAt - item.turnStartedAt) ||
        item.generationMs !== undefined && (!item.generationMs || item.outputTokens < 2) ||
        item.engineMs !== undefined && (!item.engineMs || item.generationMs === undefined || item.generationMs > item.engineMs) ||
        item.connectMs !== undefined && (item.firstOutputWaitMs === undefined || item.connectMs > item.firstOutputWaitMs) ||
        item.reasoningObservedMs !== undefined && item.reasoningObservedMs > item.reportedAt - item.turnStartedAt ||
        item.reasoningReceiveWaitMs !== undefined && (item.reasoningObservedMs === undefined || item.reasoningReceiveWaitMs > item.reasoningObservedMs + 1) ||
        item.messageReceiveWaitMs !== undefined && item.messageReceiveWaitMs > item.reportedAt - item.turnStartedAt + 1 ||
        item.responseRetries !== undefined && (!count(item.responseRetries) || !item.responseRetries) ||
        item.requestTimeoutRetries !== undefined && (!count(item.requestTimeoutRetries) || !item.requestTimeoutRetries ||
          !item.responseRetries || item.requestTimeoutRetries > item.responseRetries) ||
        item.repeatedToolCalls !== undefined && (!item.toolCalls || !count(item.repeatedToolCalls) || item.repeatedToolCalls > item.toolCalls ||
          item.ordinal === 1 && item.repeatedToolCalls === item.toolCalls) ||
        (!item.toolCalls && (item.toolWallMs !== undefined || item.toolDispatchMs !== undefined || item.toolHandlerMs !== undefined)) ||
        previous && (item.reportedAt < previous.reportedAt || item.turnStartedAt < previous.turnStartedAt ||
          item.turnStartedAt === previous.turnStartedAt && item.ordinal <= previous.ordinal)) return bad()
    previous = item
    return item
  })
  return { truncated: report.truncated, responses }
}
