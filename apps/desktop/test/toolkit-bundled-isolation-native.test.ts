import { expect, it, vi } from 'vitest'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { compileRendererProfileCli } from '../../../packages/core/test/helpers/renderer-profile-cli.js'
import { nativeMain, oneCli, until } from './toolkit-main.fixture.js'
import { ToolkitOwner } from '../src/main/toolkit-owner.js'

it('saves settings and observes exact tools when an unrelated bundled script is unavailable', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'amx-toolkit-isolation-'))
  const toolEnv = ['AGENTMUX_TOOLKIT_CLI', 'AGENTMUX_TOOLKIT_ASSET'] as const
  const prior = toolEnv.map(name => process.env[name])
  let main: Awaited<ReturnType<typeof nativeMain>> | undefined
  try {
    const script = join(directory, 'performance.mjs')
    await symlink(resolve('apps/desktop/resources/toolkit/performance.mjs'), script)
    process.env.AGENTMUX_TOOLKIT_ASSET = script
    process.env.AGENTMUX_TOOLKIT_CLI = await compileRendererProfileCli(resolve(import.meta.dirname, '../../..'), directory, {})
    main = await nativeMain()
    const product = main

    const config = await product.store.get()
    const edited = { ...config, toolkit: { ...config.toolkit, mobileConnection: { enabled: true, statusBar: 'label', showActiveDevices: true } } }
    const observation = vi.spyOn(ToolkitOwner.prototype, 'configurationChanged')
      .mockImplementationOnce(() => { throw new Error('Unrelated Toolkit observer failed') })
    const saved = await product.invoke('config:save', edited, config).catch(error => ({ error: String(error) }))
    expect(saved).toMatchObject({ toolkit: edited.toolkit })
    expect(observation).toHaveBeenCalledOnce()
    observation.mockRestore()
    expect(await product.store.get()).toMatchObject({ toolkit: edited.toolkit })

    const source = "process.stdout.write('unrelated tool result')"
    const path = join(product.directory, 'script-fields.json')
    await writeFile(path, JSON.stringify({ name: 'Quota', icon: 'terminal', enabled: true, autoStart: false, statusBar: 'icon',
      workspacePath: join(product.directory, 'work'), script: source, args: [], actions: [] }))
    await oneCli('toolkit', 'create', 'quota', '--input', path)
    const scriptRead = await product.rpc.call('toolkit.script', { toolId: 'quota' }).catch(error => ({ error: String(error) }))
    expect(scriptRead).toMatchObject({ script: { text: source } })
    await oneCli('toolkit', 'run', 'quota')
    await until(async () => expect((await oneCli('toolkit', 'inspect', 'quota')).result.snapshot).toMatchObject({
      state: 'succeeded', latestConfirmed: { text: 'unrelated tool result' }
    }))

    await product.invoke('toolkit:observe', 'performance', 'isolated-metrics')
    await until(async () => {
      const current = (await oneCli('toolkit', 'inspect', 'performance')).result.snapshot
      expect(current.state, current.reason).toBe('observing')
      expect(current.sequence).toBeGreaterThan(0)
    }, 12_000)
    await expect(product.rpc.call('toolkit.inspect', { toolId: 'builtin:mobile-connection' })).rejects.toThrow(/manifest\.json/u)
  } finally {
    try { await main?.close() }
    finally {
      for (const [index, name] of toolEnv.entries()) {
        if (prior[index] === undefined) delete process.env[name]
        else process.env[name] = prior[index]
      }
      await rm(directory, { recursive: true, force: true })
    }
  }
}, 75_000)
