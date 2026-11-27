import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaultAgentMuxControlSocketPath } from '@agentmux/core'

export async function localMeshIdentityNamespace(originalUserData: string) {
  const profile = await realpath(originalUserData) + '.new-identity'
  const key = createHash('sha256').update(profile).digest('hex').slice(0, 20)
  const runtime = join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), `amux-setup-${process.getuid?.()}-${key}`)
  const state = join(profile, 'runtime-state')
  const environment = { AGENTMUX_RUNTIME_DIRECTORY: runtime, AGENTMUX_STATE_DIRECTORY: state }
  return {
    profile, runtime, state, environment, socketPath: defaultAgentMuxControlSocketPath(environment),
    storePath: join(profile, 'agent-sessions.json')
  }
}
