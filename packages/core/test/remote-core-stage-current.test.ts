import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { STAGE_CORE } from '../src/remote-core-upgrade-programs.js'

const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')

it.each(['relative', 'absolute'])('staging cannot activate the missing target of a %s current link', async kind => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'core-stage-current-'))
  try {
    const releases = join(stateDirectory, 'core-releases'), current = join(releases, 'current')
    const payload = join(stateDirectory, 'payload')
    await mkdir(releases)
    await mkdir(join(payload, 'dist'), { recursive: true })
    async function candidate(name: string) {
      const files = []
      for (const [path, content] of Object.entries({
        'package.json': JSON.stringify({ name, type: 'module' }),
        'dist/headless-runtime.js': 'export {}',
        'dist/directory-write.js': 'export function assertDirectoryWriteSupport() {}'
      })) {
        await writeFile(join(payload, path), content)
        files.push({ path, sha256: hash(content), mode: 0o644 })
      }
      const archive = execFileSync('tar', ['-czf', '-', '-C', payload, '.'])
      const digest = hash(JSON.stringify(files))
      const input = JSON.stringify({ stateDirectory, digest, files, node: process.execPath, operationId: name,
        archive: archive.toString('base64'), archiveDigest: hash(archive) })
      return { digest, stage: () => spawnSync(process.execPath, ['-e', STAGE_CORE], { input, encoding: 'utf8' }) }
    }
    const original = await candidate('missing'), other = await candidate('other')
    const target = kind === 'relative' ? original.digest : join(releases, original.digest)
    await symlink(target, current)
    const blocked = original.stage()
    expect(blocked.status).toBe(1)
    expect(blocked.stderr).toContain('would activate')
    expect(await readdir(releases)).toEqual(['current'])
    const staged = other.stage()
    expect(staged.status, staged.stderr).toBe(0)
    expect(JSON.parse(staged.stdout)).toMatchObject({ digest: other.digest, releaseDirectory: join(releases, other.digest) })
    expect(await readlink(current)).toBe(target)
    expect((await readdir(releases)).sort()).toEqual([other.digest, 'current'].sort())
  } finally {
    await rm(stateDirectory, { recursive: true, force: true })
  }
})
