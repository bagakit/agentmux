import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AgentMuxError, startHeadlessAgentMux } from '../../dist/index.js'

const stateDirectory = process.env.AGENTMUX_STATE_DIRECTORY
const owner = await startHeadlessAgentMux({
  socketPath: join(process.env.AGENTMUX_RUNTIME_DIRECTORY, 'headless.sock')
})
const writeTerminal = owner.client.writeTerminal.bind(owner.client)
owner.client.writeTerminal = async (...args) => {
  const path = join(stateDirectory, 'lose-terminal-input-receipt')
  if (!existsSync(path)) return await writeTerminal(...args)
  if (readFileSync(path, 'utf8') === 'after-write') await writeTerminal(...args)
  throw new AgentMuxError('The private test lost the original input receipt.', 'CTXMUX_DISCONNECTED')
}
process.stdout.write(JSON.stringify({ owner: owner.ownerIdentity(), socketPath: owner.socketPath }) + '\n')
process.once('SIGTERM', () => { void owner.stop() })
