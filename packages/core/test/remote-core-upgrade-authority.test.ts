import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { READ_UPGRADE_AUTHORITY } from '../src/remote-core-upgrade-programs.js'

const hash = (source: string) => createHash('sha256').update(source).digest('hex')

it('loads only the inventoried authority reader in the exact candidate and owner namespace', async () => {
  const stateDirectory = await mkdtemp(join(await realpath(tmpdir()), 'core-authority-'))
  try {
    const storePath = join(stateDirectory, 'sessions.json'), env = { AGENTMUX_RUNTIME_DIRECTORY: join(stateDirectory, 'run') }
    const reader = 'dist/upgrade-authority.js'
    const source = `export async function inspectUpgradeAuthority(location,env){return {location,env}}`
    const files = [{ path: 'package.json', source: '{"type":"module"}' }, { path: reader, source }]
    const releases = join(stateDirectory, 'core-releases'), staged = join(releases, 'staged')
    await mkdir(join(staged, 'dist'), { recursive: true })
    const inventory = []
    for (const file of files) {
      const path = join(staged, file.path)
      await writeFile(path, file.source)
      inventory.push({ path: file.path, sha256: hash(file.source), mode: (await stat(path)).mode & 0o777 })
    }
    const digest = hash(JSON.stringify(inventory)), root = join(releases, digest)
    await rename(staged, root)
    await writeFile(join(root, 'deployment.json'), JSON.stringify({ digest, files: inventory }))
    const read = () => spawnSync(process.execPath, ['-e', READ_UPGRADE_AUTHORITY], {
      input: JSON.stringify({ stateDirectory, storePath, env, digest }), encoding: 'utf8', timeout: 10_000
    })
    const first = read()
    expect(first.status, first.stderr).toBe(0)
    expect(JSON.parse(first.stdout)).toEqual({ location: { stateDirectory, storePath }, env })

    const changed = source + '; console.log("unexpected reader executed")'
    await writeFile(join(root, reader), changed)
    for (const alteredInventory of [false, true]) {
      if (alteredInventory) {
        const altered = inventory.map(file => file.path === reader ? { ...file, sha256: hash(changed) } : file)
        await writeFile(join(root, 'deployment.json'), JSON.stringify({ digest, files: altered }))
      }
      const retry = read()
      expect(retry.status).toBe(1)
      expect(retry.stdout).toBe('')
      expect(retry.stderr).not.toContain(stateDirectory)
    }
  } finally {
    await rm(stateDirectory, { recursive: true, force: true })
  }
})
