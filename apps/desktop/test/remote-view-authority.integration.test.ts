import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

async function verifyAuthority(scope: 'authority' | 'signed-route') {
  const { stdout } = await promisify(execFile)(process.execPath, [
    '--experimental-transform-types', '--import', './apps/host/test/mobile-web-node-loader.mjs',
    'apps/desktop/scripts/verify-mesh-device-access.mjs',
  ], {
    cwd: resolve(import.meta.dirname, '../../..'), timeout: 210_000,
    env: { ...process.env, AGENTMUX_REMOTE_VIEW_SCOPE: scope },
  })
  return stdout
}

it('refuses wrong or withdrawn workface access and keeps the original window and Native Run', async () => {
  const stdout = await verifyAuthority('authority')
  expect(stdout).toContain('Remote View reused the original authorized window and retained its draft under reordered candidates and revoked access')
  expect(stdout).toMatch(/"originalRunId":"[^"]+","nativeInputs":1/)
}, 220_000)

it('applies the original signed Relay actor and receiver scopes to a real workface and terminal', async () => {
  const stdout = await verifyAuthority('signed-route')
  expect(stdout).toContain('Signed Relay reused the original workface without the separate input scope observation')
  expect(stdout).toContain('Signed Relay candidates shared one original route discovery')
  expect(stdout).toContain('Signed Relay input channels reported and enforced each individual grant and revocation')
  expect(stdout).toContain('Signed Relay Remote View kept the original actor, read its terminal, and refused resource-only, write and revoked access')
  expect(stdout).toContain('Signed route revocation retained the original Native Run')
}, 220_000)
