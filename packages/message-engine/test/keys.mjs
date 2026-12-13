// An application-specific schema. No key fields are read by the engine.
export const keys = {
  parts: key => ({ producer: key.kind, scope: key.agentSessionId, id: key.kind === 'message' ? key.messageId : key.submissionId,
    target: key.expectedRun.runId, attemptId: key.attemptId }),
  withAttempt: (key, attemptId) => ({ ...key, attemptId })
}
