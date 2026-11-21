import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

it('retains the original window, draft and live terminal across an approved carrier handover', async () => {
  const { stdout } = await promisify(execFile)(process.execPath, [
    '--experimental-transform-types', '--import', './apps/host/test/mobile-web-node-loader.mjs',
    'apps/desktop/scripts/verify-mesh-device-access.mjs',
  ], {
    cwd: resolve(import.meta.dirname, '../../..'), timeout: 210_000,
    env: { ...process.env, AGENTMUX_REMOTE_VIEW_SCOPE: 'live-continuity' },
  })
  expect(stdout).toContain('Remote View retained its original window, draft, terminal and cursor after a live carrier cut')
}, 220_000)
