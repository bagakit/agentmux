import { mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, vi } from 'vitest'

// Install before the workbench and its clients read process defaults.
const home = mkdtempSync(join(tmpdir(), 'agentmux-workbench-'))
vi.stubEnv('HOME', home)
afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})
expect(homedir()).toBe(home)
