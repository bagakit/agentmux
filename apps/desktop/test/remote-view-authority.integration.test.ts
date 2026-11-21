import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

it('refuses wrong or withdrawn workface access and keeps the original window and Native Run', async () => {
  const { stdout } = await promisify(execFile)(process.execPath, [
    '--experimental-transform-types', '--import', './apps/host/test/mobile-web-node-loader.mjs',
    'apps/desktop/scripts/verify-mesh-device-access.mjs',
  ], {
    cwd: resolve(import.meta.dirname, '../../..'), timeout: 210_000,
    env: { ...process.env, AGENTMUX_REMOTE_VIEW_SCOPE: 'authority' },
  })
  expect(stdout).toContain('Remote View reused the original authorized window and retained its draft under reordered candidates and revoked access')
  expect(stdout).toMatch(/"originalRunId":"[^"]+","nativeInputs":1/)
}, 220_000)
