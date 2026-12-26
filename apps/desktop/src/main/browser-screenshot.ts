import { createHmac, randomBytes } from 'node:crypto'
import { AgentMuxError, browserRunProgram, parseBrowserScreenshot } from '@agentmux/core/control'
import type { BrowserAutomationGate } from './browser-automation-gate.js'

/** The issuer lives with one Desktop. A retained PNG never authorizes reading arbitrary script results. */
export function browserScreenshotAccess(authorize: BrowserAutomationGate) {
  let key = randomBytes(32)
  function invalidate() { key = randomBytes(32) }
  async function prepare(id: string, raw: unknown, caller?: { agentSessionId: string }) {
    const request = parseBrowserScreenshot(raw)
    const epoch = key
    const check = async () => {
      await authorize(id, caller)
      if (epoch !== key) throw new AgentMuxError('Screenshot access changed. Request a new capture.', 'CONTROL_PERMISSION_DENIED')
    }
    await check()
    const proofFor = (reference: unknown) => createHmac('sha256', epoch)
      .update(JSON.stringify([id, caller?.agentSessionId ?? null, reference])).digest('hex')
    function program() {
      if (request.kind === 'capture-read') {
        if (request.reference.browserId !== id || proofFor(request.reference) !== request.proof)
          throw new AgentMuxError('Read only this Agent’s original screenshot.', 'CONTROL_PERMISSION_DENIED')
        return `return await readResult(${JSON.stringify(request.reference)},{offset:${request.offset},maxBytes:${request.reference.maxReadBytes}})`
      }
      return browserRunProgram(request)
    }
    return { code: program(), check, async deliver<T extends { result?: unknown; runOperation: {id:string; browserId:string} }>(report: T) {
      await check()
      const result = report.result
      if (request.kind !== 'capture' || !result || typeof result !== 'object' ||
          !('kind' in result) || result.kind !== 'browser-result-artifact') return report
      const read = parseBrowserScreenshot({ kind:'capture-read', reference:result, proof:'pending', offset:0 })
      if (read.kind !== 'capture-read' || read.reference.browserId !== id || report.runOperation.browserId !== id ||
          read.reference.operationId !== report.runOperation.id)
        throw new AgentMuxError('The original Browser screenshot could not be confirmed.', 'CONTROL_PROTOCOL_ERROR')
      return { ...report, result:{...result, captureProof:proofFor(read.reference)} }
    } }
  }
  return {prepare, invalidate}
}
