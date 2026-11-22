import type { AgentInputSubmissionReceipt } from '@agentmux/core'

/** Renderer boundary fixture; real native/terminal delivery is tested separately. */
export function promptCarrierWaiting(agentSessionId: string, runId: string, submissionId: string): AgentInputSubmissionReceipt {
  const key = { kind: 'prompt' as const, agentSessionId, expectedRun: { runId }, submissionId }
  const ref = { key, waitGeneration: 1 }
  return { key, ref, persistence: 'confirmed', control: { ref, state: 'enabled', at: 1 },
    admission: null, status: 'waiting', observation: 'owned' }
}

export function promptCarrierTerminal(agentSessionId: string, runId: string, submissionId: string, text: string): AgentInputSubmissionReceipt {
  const key = { kind: 'prompt' as const, agentSessionId, expectedRun: { runId }, submissionId }
  const ref = { key, waitGeneration: 1 }, gateId = 'original-write-gate', data = text + '\r'
  return { key, ref, status: 'terminal-confirmed', persistence: 'confirmed', observation: 'closed',
    control: { ref, state: 'dispatch-authorized', gateId, at: 1 },
    admission: { agentSessionId, run: key.expectedRun, admission: { inputKey: key, inputDispatch: { ref, gateId },
      submissionId, operationId: 'terminal-write', transport: 'pty', startByte: 0,
      endByte: new TextEncoder().encode(data).byteLength, acknowledged: true,
      intent: { run: key.expectedRun, ownerInstanceId: 'original-owner', prompt: text, execution: 'immediate',
        admissionIntent: { kind: 'manual-actor', expectedRun: key.expectedRun }, plan: { kind: 'single-phase', data }, message: { userContent: text } } } } }
}
