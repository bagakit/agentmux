import { mintObjectId } from '@agentmux/core/object-id'
import { agentMuxControlTimeoutMs, type MetricsRendererRequest, type MetricsRendererResult } from '@agentmux/core/control'
import type {
  AgentMuxControlError,
  AgentMuxControlErrorCode,
  AgentMuxControlRequest,
  AgentMuxControlResult
} from '@agentmux/core'
import { AgentMuxError, AGENTMUX_CONTROL_SCHEMA_VERSION, parseAgentMuxControlReceipt } from '@agentmux/core'
import type {
  DesktopControlCancellation,
  DesktopControlRequest, DesktopControlResult,
  DesktopControlResponse
} from '../shared/contracts.js'
import type { SystemWebUrlRequest, SystemWebUrlResult } from '../shared/system-web-url.js'
import type { SystemWebFileRequest, SystemWebFileResult } from '../shared/system-web-file.js'
import { nameChangeRequests } from './name-change-audit.js'

type PendingControl = {
  admission?: { ticket: string; authorize: () => Promise<void> }
  request: DesktopControlRequest
  nameRequest: ReturnType<typeof nameChangeRequests.getStore>
  resolve(value: DesktopControlResult): void
  reject(error: Error): void
  timeout: NodeJS.Timeout | null
}

type DesktopControlTransport = {
  isAvailable(): boolean
  sendRequest(request: DesktopControlRequest, ticket?: string): void
  sendCancellation(cancellation: DesktopControlCancellation): void
}

function controlError(error: AgentMuxControlError): Error {
  const receipt = parseAgentMuxControlReceipt({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: null, operation: null, ok: false, error })
  if (receipt.ok) throw new AgentMuxError('Control failure receipt is invalid.', 'CONTROL_PROTOCOL_ERROR')
  const original = receipt.error
  if (original.code !== 'MESSAGE_TARGET_NOT_UNIQUE' && original.cause) {
    const data = original.cause
    const failure = Object.assign(new AgentMuxError(data.message, data.code, data.detail, data.controlFailure ?? original.controlFailure, data.logId),
      original.details === undefined ? {} : { details: original.details })
    Object.defineProperty(failure, 'cause', { value: Object.assign(new Error(original.message), { code: original.code }) })
    return failure
  }
  return Object.assign(new Error(original.message), {
    code: original.code,
    ...(original.code !== 'MESSAGE_TARGET_NOT_UNIQUE' && original.details ? { details: original.details } : {}),
    ...(original.code === 'MESSAGE_TARGET_NOT_UNIQUE' ? { candidates: original.candidates } : {}),
    ...(original.code !== 'MESSAGE_TARGET_NOT_UNIQUE' && original.controlFailure ? { controlFailure: original.controlFailure } : {})
  })
}

function bridgeError(
  code: 'CONTROL_UNAVAILABLE' | 'CONTROL_REQUEST_CONFLICT' | 'CONTROL_TIMEOUT',
  message: string
): Error & { code: AgentMuxControlErrorCode } {
  return Object.assign(new Error(message), { code })
}

export class DesktopControlIpcBridge {
  private readonly pending = new Map<string, PendingControl>()

  constructor(private readonly transport: DesktopControlTransport) {}

  execute(request: AgentMuxControlRequest, signal?: AbortSignal, authorizePageFocus?: () => Promise<void>): Promise<AgentMuxControlResult>
  execute(request: MetricsRendererRequest, signal?: AbortSignal): Promise<MetricsRendererResult>
  execute(request: SystemWebUrlRequest, signal?: AbortSignal): Promise<SystemWebUrlResult>
  execute(request: SystemWebFileRequest, signal?: AbortSignal): Promise<SystemWebFileResult>
  execute(request: Extract<DesktopControlRequest, { operation: 'workbench.message.target' }>, signal?: AbortSignal): Promise<Extract<DesktopControlResult, { operation: 'workbench.message.target' }>>
  execute(request: Extract<DesktopControlRequest, { operation: 'worktree.closeout.prepare' }>, signal?: AbortSignal): Promise<Extract<DesktopControlResult, { operation: 'worktree.closeout.prepare' }>>
  execute(request: import('../shared/workbench-close-control.js').WorkbenchCloseRendererRequest, signal?: AbortSignal): Promise<import('../shared/workbench-close-control.js').WorkbenchCloseRendererResult>
  async execute(request: DesktopControlRequest, signal?: AbortSignal, authorizePageFocus?: () => Promise<void>): Promise<DesktopControlResult> {
    if (!this.transport.isAvailable()) {
      throw bridgeError('CONTROL_UNAVAILABLE', 'Desktop Control owner is unavailable.')
    }
    if (this.pending.has(request.requestId)) {
      throw bridgeError('CONTROL_REQUEST_CONFLICT', 'Desktop Control request ID is already pending.')
    }
    if (signal?.aborted) throw bridgeError('CONTROL_UNAVAILABLE', 'Automatic input observation was cancelled.')
    const abort = () => this.endObservation(request.requestId, bridgeError('CONTROL_UNAVAILABLE', 'Automatic input observation was cancelled.'))
    try { return await new Promise<DesktopControlResult>((resolve, reject) => {
      // 预算与判据都取 core 的那一处（agentMuxControlTimeoutMs）：这条 IPC 路与 CLI→daemon 的 socket
      // 路是同一个请求的两条到达方式，等待方不同而预算必须相同。此前两侧各手抄 2_000/60_000，且
      // 「哪些操作算慢」在这里被内联展开成四项析取——加一个慢操作时只改 core 的人会得到一个全绿的
      // 仓库，而这条路静默给它 2 秒。
      // DiagnosticEvidenceQuery owns caller deadlines. A cancelled observation is not an
      // actual Renderer reply: retain this admitted read and its query slot until reply/disposal.
      // Focus applies navigation before awaiting its original durable checkpoint.
      // Keep its reply until that owner settles, caller cancellation or disposal.
      const timeout = request.operation === 'inspect.mote-context' || request.operation === 'focus' ? null : setTimeout(() => {
        this.endObservation(
          request.requestId,
          bridgeError('CONTROL_TIMEOUT', 'Desktop Control request timed out.')
        )
      }, agentMuxControlTimeoutMs(request.operation === 'workbench.message.target' ? 'inspect.region' : request.operation === 'workbench.close.capture' || request.operation === 'workbench.close.reserve' || request.operation === 'workbench.close.validate' || request.operation === 'workbench.close.release' || request.operation === 'workbench.close.commit' || request.operation === 'worktree.closeout.prepare' ? 'space.mv' : request.operation === 'metrics.renderer' ? 'metrics.get' : request.operation === 'browser.openFromSystem' || request.operation === 'browser.openFileFromSystem' ? 'open.browser' : request.operation))
      const admission = authorizePageFocus && { ticket: mintObjectId(), authorize: authorizePageFocus }
      this.pending.set(request.requestId, { request: structuredClone(request), ...(admission && { admission }),
        nameRequest: nameChangeRequests.getStore(), resolve, reject, timeout })
      signal?.addEventListener('abort', abort, { once: true })
      try {
        if (admission) this.transport.sendRequest(request, admission.ticket)
        else this.transport.sendRequest(request)
      } catch (error) {
        this.pending.delete(request.requestId)
        if (timeout) clearTimeout(timeout)
        reject(Object.assign(
          bridgeError('CONTROL_UNAVAILABLE', 'Desktop Control owner is unavailable.'),
          { cause: error }
        ))
      }
    }) } finally { signal?.removeEventListener('abort', abort) }
  }

  /** Renderer readiness can arrive after expiry or cancellation. A reused
   * request ID must never satisfy a former document's admission. */
  async admitPageFocus(requestId: string, ticket: string): Promise<boolean> {
    const pending = this.pending.get(requestId)
    if (!pending?.admission || pending.admission.ticket !== ticket || pending.request.operation !== 'focus') return false
    const { authorize } = pending.admission
    delete pending.admission
    try {
      await authorize()
      return this.pending.get(requestId) === pending
    } catch (error) {
      if (this.pending.get(requestId) === pending) {
        this.pending.delete(requestId)
        pending.reject(error instanceof Error ? error : new Error('Page permission could not be confirmed.'))
      }
      return false
    }
  }

  /** An IPC relay may refer to an admitted host request, but cannot supply its actor. */
  nameRequest(requestId: string, matches: (request: DesktopControlRequest) => boolean):
    NonNullable<ReturnType<typeof nameChangeRequests.getStore>> {
    const pending = this.pending.get(requestId)
    if (!pending?.nameRequest || !matches(pending.request)) throw bridgeError('CONTROL_REQUEST_CONFLICT',
      'The name change does not match an active admitted Control operation. Retry the exact original request.')
    return structuredClone(pending.nameRequest)
  }

  accept(response: DesktopControlResponse): boolean {
    const pending = this.pending.get(response.requestId)
    if (!pending) return false
    this.pending.delete(response.requestId)
    if (pending.timeout) clearTimeout(pending.timeout)
    if (response.ok) pending.resolve(response.result)
    else {
      try { pending.reject(controlError(response.error)) }
      catch (error) { pending.reject(error instanceof Error ? error : new AgentMuxError('Control failure receipt is invalid.', 'CONTROL_PROTOCOL_ERROR')) }
    }
    return true
  }

  dispose(): void {
    for (const requestId of [...this.pending.keys()]) {
      this.cancel(
        requestId,
        bridgeError('CONTROL_UNAVAILABLE', 'Desktop Control owner was disposed.')
      )
    }
  }

  private endObservation(requestId: string, error: Error & { code: AgentMuxControlErrorCode }): void {
    const pending = this.pending.get(requestId)
    if (pending?.request.operation === 'inspect.mote-context') return
    if (pending?.request.operation !== 'file.format') return this.cancel(requestId, error)
    // An accepted format owns a draft edit. Ending its reader cannot cancel that edit.
    // Retain the ID until the actual reply or owner disposal, so retry cannot start it twice.
    if (pending.timeout) clearTimeout(pending.timeout)
    pending.reject(Object.assign(new Error(
      'Observation of file formatting has ended. The accepted formatting may still finish in the original File Region. Inspect its current draft before deciding whether to retry.'
    ), { code: error.code }))
  }

  private cancel(requestId: string, error: Error & { code: AgentMuxControlErrorCode }): void {
    const pending = this.pending.get(requestId)
    if (!pending) return
    this.pending.delete(requestId)
    if (pending.timeout) clearTimeout(pending.timeout)
    try {
      if (this.transport.isAvailable()) {
        this.transport.sendCancellation({ requestId, code: error.code, message: error.message })
      }
    } catch {
      // The timeout/disposal error remains primary if the Renderer vanishes mid-send.
    } finally {
      pending.reject(error)
    }
  }
}
