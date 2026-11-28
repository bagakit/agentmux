import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { stopProbeProcesses } from '../../probe-process.mjs'

// A live Desktop can register its Host again during shutdown. Reap the original
// child before withdrawing the service, then collect any detached descendants.
export async function stopTerminalProbe(desktop, root, unregisterHost) {
  const running = () => desktop.exitCode === null && desktop.signalCode === null
  for (let i = 0; i < 60 && running(); i++) await delay(100)
  const exitedBeforeReaping = !running()
  if (running()) {
    const exit = once(desktop, 'exit', { signal: AbortSignal.timeout(5000) })
    desktop.kill('SIGKILL')
    try { await exit } catch (error) {
      desktop.unref()
      desktop.stderr?.unref()
      throw error
    }
  }
  await unregisterHost()
  await stopProbeProcesses(desktop.pid, root)
  return exitedBeforeReaping
}
