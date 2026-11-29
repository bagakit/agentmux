// @vitest-environment node
import { afterAll, expect, it, onTestFinished, vi } from 'vitest'
import { agentMuxCliHelpCatalog, agentMuxCliHelpDetails, agentMuxCommandHelp } from '@agentmux/core/cli-help'
import { AgentMuxNotebookStore } from '@agentmux/core/notebook-store'
import { bridge, owningBridge } from './helpers/first-execution-ipc-bridge'

// The actual preload binds to one isolated window before the Main registration.
vi.hoisted(() => vi.stubGlobal('window', {}))
afterAll(() => vi.unstubAllGlobals())

// Real preload and Main handlers over the private Electron carrier. Never execute a business command.
it('passes the offline catalog and only the selected guidance through the trusted document bridge', async () => {
  // Notebook subscriptions start independent file watchers outside the command reader.
  const subscribe = vi.spyOn(AgentMuxNotebookStore.prototype, 'subscribe').mockReturnValue(() => {})
  onTestFinished(() => subscribe.mockRestore())
  const { sender, dispose } = await owningBridge()
  onTestFinished(dispose)
  const { ui } = bridge.api!
  const entries = structuredClone(await ui.readCliCatalog())
  expect(entries.length).toBeGreaterThan(0)
  expect(entries).toEqual(agentMuxCliHelpCatalog())
  const path = 'storage.restore.inspect'
  expect(entries.find(item => item.path === path)?.usage).toContain('--operation ID')
  const notes = await ui.readCliHelp(path, false)
  expect(notes).toBeTruthy()
  expect(notes).toBe(agentMuxCliHelpDetails(path))
  const page = await ui.readCliHelp(path, true)
  expect(page).toContain('Usage: amux storage restore inspect')
  expect(page).toBe(agentMuxCommandHelp(path, 'full'))
  expect(await ui.readCliHelp('unknown.path', true)).toBeUndefined()
  for (const channel of ['ui:readCliCatalog', 'ui:readCliHelp']) {
    const handler = bridge.handlers.get(channel)!
    await expect(Promise.resolve().then(() => handler({ sender, senderFrame: {} }, path, true)))
      .rejects.toThrow('Untrusted application')
  }
}, 30_000)
