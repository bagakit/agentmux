import type { AgentInputSubmissionReceipt } from '@agentmux/core'

/** Renderer boundary fixture. Native and terminal delivery are tested separately. */
function promptCarrierRef(agentSessionId: string, runId: string, submissionId: string) {
  const key = { kind: 'prompt' as const, agentSessionId, expectedRun: { runId }, submissionId }
  return { key, ref: { key, waitGeneration: 1 } }
}

export function promptCarrierWaiting(agentSessionId: string, runId: string, submissionId: string): AgentInputSubmissionReceipt {
  const { key, ref } = promptCarrierRef(agentSessionId, runId, submissionId)
  return { key, ref, persistence: 'confirmed', control: { ref, state: 'enabled', at: 1 },
    admission: null, status: 'waiting', observation: 'owned' }
}

export function promptCarrierUnknown(agentSessionId: string, runId: string, submissionId: string): AgentInputSubmissionReceipt {
  const { key, ref } = promptCarrierRef(agentSessionId, runId, submissionId)
  return { key, ref, persistence: 'confirmed', status: 'unknown', observation: 'closed', admission: null,
    control: { ref, state: 'dispatch-authorized', gateId: 'original-write-gate', at: 1 } }
}

export function promptCarrierTerminal(agentSessionId: string, runId: string, submissionId: string, text: string): AgentInputSubmissionReceipt {
  const { key, ref } = promptCarrierRef(agentSessionId, runId, submissionId)
  const gateId = 'original-write-gate', data = text + '\r'
  return { key, ref, status: 'terminal-confirmed', persistence: 'confirmed', observation: 'closed',
    control: { ref, state: 'dispatch-authorized', gateId, at: 1 },
    admission: { agentSessionId, run: key.expectedRun, admission: { inputKey: key, inputDispatch: { ref, gateId },
      submissionId, operationId: 'terminal-write', transport: 'pty', startByte: 0,
      endByte: new TextEncoder().encode(data).byteLength, acknowledged: true,
      intent: { run: key.expectedRun, ownerInstanceId: 'original-owner', prompt: text, execution: 'immediate',
        admissionIntent: { kind: 'manual-actor', expectedRun: key.expectedRun }, plan: { kind: 'single-phase', data }, message: { userContent: text } } } } }
}
