import { mkdtemp, rm, stat, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAcpProbe } from '@agentmux/providers/acp/acp-probe'
import { expect, it, vi } from 'vitest'
import { acpFraming } from '../src/providers/acp-owner.js'
import { fixturePath } from './helpers/fixture-values.js'

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, stat: vi.fn(fs.stat) }
})

it('checks equivalent directories once per scoped ACP observation, independently of the number of sessions', async () => {
  const root = await mkdtemp(fixturePath('tmp/acp-scope-'))
  const alias = join(root, 'alias')
  const command = fileURLToPath(new URL('./fixtures/acp-probe-cli.mjs', import.meta.url))
  const probe = createAcpProbe(acpFraming, (args, env) => ({ args, env }))
  try {
    await symlink(root, alias, 'dir')
    for (const scenario of ['scope-exact', 'scope-alias', 'scope-many']) {
      vi.mocked(stat).mockClear()
      const observation = await probe({ command, args: ['acp', scenario], workspacePath: root,
        env: { ACP_PROBE_TRACE: join(root, 'requests.ndjson') } })
      expect(observation.service, scenario).toMatchObject({ stage: 'session/list', state: 'ready' })
      const reads = vi.mocked(stat).mock.calls.map(([path]) => path)
      expect(reads.sort(), scenario).toEqual(scenario === 'scope-exact' ? [] : [root, alias])
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 20_000)
