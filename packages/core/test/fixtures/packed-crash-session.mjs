import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// These workers crash at a specific input acknowledgement. Establish the real
// native identity first so SessionStart cannot race that initial observation.
export async function createCrashSession(client, { env, ...request }) {
  const commandOverride = process.env.AGENTMUX_FAKE_CODEX
  if (!commandOverride) throw new Error('AGENTMUX_FAKE_CODEX is required')
  const directory = process.env.AGENTMUX_RUNTIME_DIRECTORY
  const gate = join(directory, 'native-ready-' + request.agentSessionId)
  const session = await client.createAgent({
    ...request,
    providerId: 'codex',
    executorId: 'codex',
    workspacePath: process.cwd(),
    commandOverride,
    env: {
      ...env,
      AGENTMUX_FAKE_START_GATE: gate,
      AGENTMUX_FAKE_NATIVE_RECORD: '1',
      AGENTMUX_FAKE_NATIVE_RECORD_DIRECTORY: directory
    }
  })
  while (!client.agentSession(session.agentSessionId).nativeHandle) await delay(10)
  await writeFile(gate, '', { flag: 'wx' })
  return session
}
