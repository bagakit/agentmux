import { AGENTMUX_RPC_MAX_MESSAGE_BYTES } from './rpc-frame-budget.js'
import { parseBrowserOpenMismatch } from './control-browser-targets.js'
import { validateDeliveryLogId } from './delivery-attempt.js'
import { JSONRPCErrorCode, createJSONRPCErrorResponse, type JSONRPCRequest, type JSONRPCResponse, type JSONRPCID } from 'json-rpc-2.0'
import { AgentMuxError, isStorageCapacityFailure, parseAgentMuxCreationFailure, parseAgentMuxStorageFailure, parseAgentExecutionFailure,
  sqliteFullFailure, storageCapacityFailure, type AgentMuxControlFailure, type AgentMuxCreationFailure, type AgentMuxStorageFailure,
  type StorageCapacityFailure } from './errors.js'
import type { AgentExecutionFailure } from './agent-execution-contract.js'
import { rpcRecord } from './rpc-data.js'
export { rpcRecord } from './rpc-data.js'
export type { JSONRPCRequest, JSONRPCResponse, JSONRPCID } from 'json-rpc-2.0'

export type AgentMuxRpcFrame = JSONRPCResponse | JSONRPCRequest
export { AGENTMUX_RPC_MAX_MESSAGE_BYTES }
export class AgentMuxRpcError extends AgentMuxError {
  constructor(message: string, code: string, readonly rpcCode: number,
    readonly details?: unknown, readonly candidates?: unknown, detail?: string,
    controlFailure?: AgentMuxControlFailure, logId?: string, creationFailure?: AgentMuxCreationFailure,
    storageFailure?: AgentMuxStorageFailure, executionFailure?: AgentExecutionFailure, readonly storageCapacity?: StorageCapacityFailure) {
    super(message, code, detail, controlFailure, logId, creationFailure, storageFailure, executionFailure)
  }
}
export function parseRpcControlFailure(value: unknown): AgentMuxControlFailure {
  const failure = rpcRecord(value, ['disposition', 'confirmedInputBytes'], 'CONTROL_PROTOCOL_ERROR')
  if (Object.keys(failure).length !== 2 || (failure.disposition !== 'unknown' && failure.disposition !== 'not_applied') ||
    failure.confirmedInputBytes !== null && (!Number.isSafeInteger(failure.confirmedInputBytes) || (failure.confirmedInputBytes as number) < 0)) {
    throw new AgentMuxError('Invalid command confirmation facts.', 'CONTROL_PROTOCOL_ERROR')
  }
  return failure as AgentMuxControlFailure
}
export function rpcFailure(id: JSONRPCID, error: unknown): JSONRPCResponse {
  const source = error instanceof Error ? error as Error & { code?: string; detail?: string; details?: unknown; candidates?: unknown; controlFailure?: AgentMuxControlFailure; logId?: string; creationFailure?: AgentMuxCreationFailure; storageFailure?: AgentMuxStorageFailure; executionFailure?: AgentExecutionFailure } : null
  const code = typeof source?.code === 'string' ? source.code : source instanceof DOMException ? source.name : 'CONTROL_FAILED'
  const detail = typeof source?.detail === 'string' ? source.detail : undefined
  const storageFailure = source?.storageFailure ?? sqliteFullFailure(error)
  const storageCapacity = source instanceof AgentMuxRpcError ? source.storageCapacity ?? storageCapacityFailure(error) : storageCapacityFailure(error)
  const numeric = code === 'INVALID_CONTROL_REQUEST' ? JSONRPCErrorCode.InvalidParams
    : code === 'RPC_METHOD_NOT_FOUND' ? JSONRPCErrorCode.MethodNotFound : -32000
  return createJSONRPCErrorResponse(id, numeric, source?.message ?? 'Public service failed.', {
    code, ...(source?.logId === undefined ? {} : { logId: validateDeliveryLogId(source.logId) }), ...(detail === undefined ? {} : { detail }),
    ...(source?.details === undefined ? {} : { details: source.details }),
    ...(source?.controlFailure === undefined ? {} : { controlFailure: parseRpcControlFailure(source.controlFailure) }),
    ...(source?.creationFailure === undefined ? {} : { creationFailure: parseAgentMuxCreationFailure(source.creationFailure) }),
    ...(storageFailure === undefined ? {} : { storageFailure: parseAgentMuxStorageFailure(storageFailure) }),
    ...(storageCapacity === undefined ? {} : { storageCapacity }),
    ...(source?.executionFailure === undefined ? {} : { executionFailure: parseAgentExecutionFailure(source.executionFailure) }),
    ...(source?.candidates === undefined ? {} : { candidates: source.candidates })
  })
}
export function isRpcId(value: unknown): value is JSONRPCID {
  return value === null || typeof value === 'string' || typeof value === 'number' && Number.isFinite(value)
}
export function parseRpcRequest(value: unknown): JSONRPCRequest {
  const source = rpcRecord(value, ['jsonrpc', 'id', 'method', 'params'], 'CONTROL_PROTOCOL_ERROR')
  if (source.jsonrpc !== '2.0' || typeof source.method !== 'string' || !source.method ||
    Object.hasOwn(source, 'id') && !isRpcId(source.id)) {
    throw new AgentMuxError('Expected a JSON-RPC 2.0 request.', 'CONTROL_PROTOCOL_ERROR')
  }
  if (source.params !== undefined && (!source.params || typeof source.params !== 'object')) {
    throw new AgentMuxError('RPC parameters must be structured.', 'INVALID_CONTROL_REQUEST')
  }
  return source as unknown as JSONRPCRequest
}
export function parseRpcOpeningCancel(value: unknown): string | number {
  const request = parseRpcRequest(value)
  if (Object.hasOwn(request, 'id') || request.method !== 'system.opening.cancel') {
    throw new AgentMuxError('Invalid opening cancellation notification.', 'CONTROL_PROTOCOL_ERROR')
  }
  const params = rpcRecord(request.params, ['requestId'], 'CONTROL_PROTOCOL_ERROR')
  if (Object.keys(params).length !== 1 || !isRpcId(params.requestId) || params.requestId === null) {
    throw new AgentMuxError('Opening cancellation requires its original request ID.', 'CONTROL_PROTOCOL_ERROR')
  }
  return params.requestId
}
export function parseRpcResponse(value: unknown): JSONRPCResponse {
  const source = rpcRecord(value, ['jsonrpc', 'id', 'result', 'error'], 'CONTROL_PROTOCOL_ERROR')
  if (source.jsonrpc !== '2.0' || !Object.hasOwn(source, 'id') || !isRpcId(source.id) ||
    Object.hasOwn(source, 'result') === Object.hasOwn(source, 'error')) {
    throw new AgentMuxError('Invalid JSON-RPC response.', 'CONTROL_PROTOCOL_ERROR')
  }
  if (Object.hasOwn(source, 'error')) {
    const error = rpcRecord(source.error, ['code', 'message', 'data'], 'CONTROL_PROTOCOL_ERROR')
    if (!Number.isInteger(error.code) || typeof error.message !== 'string') {
      throw new AgentMuxError('Invalid JSON-RPC error.', 'CONTROL_PROTOCOL_ERROR')
    }
    if (error.data !== undefined) {
      const data = rpcRecord(error.data, ['code', 'detail', 'details', 'candidates', 'controlFailure', 'logId', 'creationFailure', 'storageFailure', 'executionFailure', 'storageCapacity'], 'CONTROL_PROTOCOL_ERROR')
      if (typeof data.code !== 'string' || data.detail !== undefined && typeof data.detail !== 'string' ||
          data.storageCapacity !== undefined && !isStorageCapacityFailure(data.storageCapacity)) throw new AgentMuxError('Invalid typed RPC error.', 'CONTROL_PROTOCOL_ERROR')
      if (data.details && typeof data.details === 'object' &&
          ['browser-open-profile-mismatch', 'browser-open-identity-mismatch'].includes(Object.getOwnPropertyDescriptor(data.details, 'kind')?.value)) {
        if (data.code !== 'LAUNCH_RESULT_MISMATCH') throw new AgentMuxError('Browser mismatch facts require their original error code.', 'CONTROL_PROTOCOL_ERROR')
        parseBrowserOpenMismatch(data.details)
      }
      if (data.logId !== undefined) validateDeliveryLogId(data.logId)
      if (data.controlFailure !== undefined) parseRpcControlFailure(data.controlFailure)
      if (data.creationFailure !== undefined) parseAgentMuxCreationFailure(data.creationFailure)
      if (data.storageFailure !== undefined) parseAgentMuxStorageFailure(data.storageFailure)
      if (data.executionFailure !== undefined) parseAgentExecutionFailure(data.executionFailure)
      if (data.code === 'MESSAGE_TARGET_NOT_UNIQUE') {
        if (!Array.isArray(data.candidates) || !data.candidates.length) throw new AgentMuxError('Ambiguous target lacks candidates.', 'CONTROL_PROTOCOL_ERROR')
        const ids = new Set<string>()
        for (const item of data.candidates) {
          const candidate = rpcRecord(item, ['agentSessionId', 'regionIds'], 'CONTROL_PROTOCOL_ERROR')
          if (typeof candidate.agentSessionId !== 'string' || !candidate.agentSessionId || ids.has(candidate.agentSessionId) ||
            !Array.isArray(candidate.regionIds) || !candidate.regionIds.length || candidate.regionIds.some(id => typeof id !== 'string' || !id) ||
            new Set(candidate.regionIds).size !== candidate.regionIds.length) throw new AgentMuxError('Invalid message target candidates.', 'CONTROL_PROTOCOL_ERROR')
          ids.add(candidate.agentSessionId)
        }
      }
    }
  }
  return source as unknown as JSONRPCResponse
}
export function rpcResponseError(response: JSONRPCResponse): AgentMuxRpcError | null {
  if (!response.error) return null
  const data = response.error.data as { code?: string; detail?: string; details?: unknown; candidates?: unknown; controlFailure?: AgentMuxControlFailure; logId?: string; creationFailure?: AgentMuxCreationFailure; storageFailure?: AgentMuxStorageFailure; executionFailure?: AgentExecutionFailure; storageCapacity?: StorageCapacityFailure } | undefined
  return new AgentMuxRpcError(response.error.message, data?.code ??
    (response.error.code === -32601 ? 'RPC_METHOD_NOT_FOUND' : 'CONTROL_PROTOCOL_ERROR'),
    response.error.code, data?.details, data?.candidates, data?.detail,
    data?.controlFailure === undefined ? undefined : parseRpcControlFailure(data.controlFailure), data?.logId,
    data?.creationFailure === undefined ? undefined : parseAgentMuxCreationFailure(data.creationFailure),
    data?.storageFailure === undefined ? undefined : parseAgentMuxStorageFailure(data.storageFailure),
    data?.executionFailure === undefined ? undefined : parseAgentExecutionFailure(data.executionFailure), data?.storageCapacity)
}
export function encodeRpcFrame(frame: unknown) {
  const json = JSON.stringify(frame)
  const text = json + '\n'
  const bytes = new TextEncoder().encode(text)
  // The decoder budgets the JSON body separately from its ASCII line delimiter.
  if (typeof json !== 'string' || bytes.byteLength > AGENTMUX_RPC_MAX_MESSAGE_BYTES + 1) throw new AgentMuxError('RPC message exceeds its bounded frame budget.', 'CONTROL_PROTOCOL_ERROR')
  return { text, bytes: bytes.buffer }
}
export function rpcEncode(frame: unknown): string {
  return encodeRpcFrame(frame).text
}
/** One bounded UTF-8 frame decoder, shared by local and remote clients. */
export class AgentMuxRpcLines {
  private readonly pending: Uint8Array[] = []
  private pendingBytes = 0
  accept(chunk: Uint8Array, onValue: (value: unknown) => void): void {
    let offset = 0
    while (offset < chunk.byteLength) {
      const newline = chunk.indexOf(10, offset)
      const end = newline < 0 ? chunk.byteLength : newline
      const part = chunk.subarray(offset, end)
      const size = this.pendingBytes + part.byteLength
      if (size > AGENTMUX_RPC_MAX_MESSAGE_BYTES) throw new AgentMuxError('RPC message exceeds its bounded frame budget.', 'CONTROL_PROTOCOL_ERROR')
      if (newline < 0) {
        this.pending.push(part.slice()); this.pendingBytes = size
        return
      }
      if (!size) throw new AgentMuxError('Empty RPC frame.', 'CONTROL_PROTOCOL_ERROR')
      let line = part
      if (this.pending.length) {
        line = new Uint8Array(size); let position = 0
        for (const piece of this.pending) { line.set(piece, position); position += piece.byteLength }
        line.set(part, position)
      }
      this.pending.length = 0; this.pendingBytes = 0
      onValue(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(line)))
      offset = newline + 1
    }
  }
  end(): void {
    if (this.pendingBytes) throw new AgentMuxError('RPC stream ended with an incomplete frame.', 'CONTROL_PROTOCOL_ERROR')
  }
}
