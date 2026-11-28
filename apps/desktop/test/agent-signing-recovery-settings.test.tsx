import { act } from 'react'
import { unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { AgentMuxMemoryAgentSessionStore } from '@agentmux/core'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server'
import { headlessFixture } from '../../../packages/core/test/helpers/headless-runtime-fixture'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { api } from '../src/renderer/src/lib/api'
import { unwrapIpcResultMethods } from '../src/shared/ipc-result'
import { bridge, owningBridge } from './helpers/first-execution-ipc-bridge'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
async function click(label: string) {
  const find = () => Array.from(document.querySelectorAll('button')).find(button => !button.closest('[hidden]') && button.textContent?.trim() === label)
  await vi.waitFor(() => expect(find()?.disabled, label).toBe(false))
  await act(async () => { find()!.click() })
}

it('checks the exact local signer and recovers a lost reply through the original Unix owner', async () => {
  const core = await headlessFixture()
  const desktop = new AgentMuxControlServer({ socketPath: join(core.root, 'desktop.sock') })
  let app: Awaited<ReturnType<typeof owningBridge>> | undefined
  try {
    await desktop.start()
    const { DEFAULT_CONFIG } = await import('../src/main/config-store')
    app = await owningBridge({ client: await core.client(), store: new AgentMuxMemoryAgentSessionStore(),
      config: structuredClone(DEFAULT_CONFIG), publicCoreEndpointPath: desktop.path })
    await Promise.all([...bridge.notesInitializations])
    const signer = unwrapIpcResultMethods(bridge.api!.workbenchRecovery, ['signingInspect', 'signingReplace'])
    vi.spyOn(api.workbenchRecovery, 'inspect').mockResolvedValue({
      document: { availability: 'present', state: 'admitted', canRestore: false, issue: null, checkedAt: 1 },
      inventory: { state: 'unavailable', issue: 'TEST_INDEPENDENT_WORKBENCH' }
    })
    vi.spyOn(api.workbenchRecovery, 'signingInspect').mockImplementation(signer.signingInspect)
    const replace = vi.spyOn(api.workbenchRecovery, 'signingReplace').mockImplementation(async request => {
      await signer.signingReplace(request)
      throw Error('Original reply lost')
    })
    const directory = join(core.root, 's')
    await Promise.all(['agent-creation-identity.json', 'agent-creation-identity.json.original'].map(name => unlink(join(directory, name))))
    await dom.render(<SettingsPanel initialSection="diagnostics-recovery" onClose={() => {}} />)
    expect(api.workbenchRecovery.signingInspect).not.toHaveBeenCalled()
    await click('Check signing key')
    await vi.waitFor(() => expect(document.querySelector('[aria-label="Agent signing key"]')?.textContent).toContain(core.owner.runtimeId))
    await click('Review new key')
    expect(document.body.textContent).toContain(core.owner.runtimeId)
    expect(replace).not.toHaveBeenCalled()
    await click('Cancel')
    expect(replace).not.toHaveBeenCalled()
    await click('Review new key')
    await click('Create new signing key')
    const input = replace.mock.calls[0]![0]
    expect(input.runtimeId).toBe(core.owner.runtimeId)
    expect(replace).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(document.body.textContent).toContain('Original reply lost'))
    await click('Check signing operation')
    expect(api.workbenchRecovery.signingInspect).toHaveBeenLastCalledWith({ operationId: input.operationId })
    await vi.waitFor(() => expect(document.body.textContent).toContain('The new key is active.'))
    expect(replace).toHaveBeenCalledOnce()
  } finally {
    try { await app?.dispose() }
    finally { await desktop.stop(); await core.cleanup() }
  }
}, 60_000)
