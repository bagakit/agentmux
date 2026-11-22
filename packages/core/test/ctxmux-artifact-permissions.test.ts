import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { matchesArtifactPermissions } from '../src/ctxmux-artifact-permissions.js'

it('accepts private copies while checking executable access and the published permission ceiling', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'artifact-permissions-'))
  try {
    const file = join(directory, 'artifact')
    await writeFile(file, 'same bytes')
    await chmod(file, 0o600)
    expect(await matchesArtifactPermissions(file, 0o600, 0o644)).toBe(true)
    expect(await matchesArtifactPermissions(file, 0o600, 0o755)).toBe(false)
    await chmod(file, 0o700)
    expect(await matchesArtifactPermissions(file, 0o700, 0o755)).toBe(true)
    await chmod(file, 0o720)
    expect(await matchesArtifactPermissions(file, 0o720, 0o755)).toBe(false)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
