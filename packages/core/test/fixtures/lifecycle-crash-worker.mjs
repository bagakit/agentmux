import {
  AgentMuxFileAgentSessionStore,
  connectLocalAgentMux
} from '@agentmux/core'

const fakeCodex = process.env.AGENTMUX_FAKE_CODEX
if (!fakeCodex) throw new Error('AGENTMUX_FAKE_CODEX is required.')

class CrashBeforeCreate extends AgentMuxFileAgentSessionStore {
  async commitLifecycle(reservation, next, ...args) {
    if (reservation.kind === 'create' && reservation.agentSessionId === 'crash-semantic') {
      process.stdout.write(`${JSON.stringify({
        type: 'run-started-before-commit',
        runId: next.run.runId
      })}\n`)
      await new Promise(() => {})
    }
    return super.commitLifecycle(reservation, next, ...args)
  }
}

const client = await connectLocalAgentMux({ store: new CrashBeforeCreate() })
await client.createAgent({
  agentSessionId: 'crash-semantic',
  createOperationId: 'crash-after-run-start',
  providerId: 'codex',
  executorId: 'codex',
  workspacePath: process.cwd(),
  prompt: 'crash-fixture',
  commandOverride: fakeCodex
})
