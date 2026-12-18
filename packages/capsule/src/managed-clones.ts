import { execFile } from 'node:child_process'
import { constants, type BigIntStats } from 'node:fs'
import { copyFile, link, lstat, mkdtemp, open, realpath, rm, type FileHandle } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const readOnly = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
const native = createRequire(import.meta.url)('fs-native-extensions') as {
  listAttrs(fd: number): Promise<string[]>
}

type Seed = { name: string; file: FileHandle; info: BigIntStats }

async function privateFile(file: FileHandle, info: BigIntStats): Promise<boolean> {
  if (
    !info.isFile() || info.nlink !== 1n || Number(info.uid) !== process.geteuid?.() ||
    (info.mode & 0o7777n) !== 0o600n || (process.umask() & 0o600) !== 0
  ) return false
  return (await native.listAttrs(file.fd)).every(
    name => process.platform === 'darwin' && name === 'com.apple.provenance',
  )
}

export async function stageClones(
  previous: string | undefined,
  destination: string,
  entries: { name: string; info: BigIntStats }[],
) {
  const paths = new Map<string, string>()
  let directory: string | undefined
  const batch = {
    paths,
    async dispose() {
      if (directory) await rm(directory, { recursive: true })
    },
  }
  if (!previous || (process.platform !== 'darwin' && process.platform !== 'linux')) return batch
  const seeds: Seed[] = []
  try {
    if (await realpath(previous) !== previous) return batch
    const volume = (await lstat(destination, { bigint: true })).dev
    for (const { name, info } of entries) {
      if (!info.isFile() || !info.size) continue
      let file: FileHandle | undefined
      try {
        const path = join(previous, name)
        const prior = await lstat(path, { bigint: true })
        if (!prior.isFile() || prior.dev !== volume || prior.size !== info.size) continue
        file = await open(path, readOnly)
        const held = await file.stat({ bigint: true })
        if (held.dev !== prior.dev || held.ino !== prior.ino || !(await privateFile(file, held))) continue
        seeds.push({ name, file, info: held })
        file = undefined
      } catch {
        continue
      } finally {
        await file?.close()
      }
    }
    if (!seeds.length) return batch
    directory = await mkdtemp(join(destination, '.copies-'))
    if (process.platform === 'darwin') {
      const originals = seeds.map(({ info }) => `/.vol/${info.dev}/${info.ino}`)
      await execute('/bin/cp', ['-cn', ...originals, directory], { env: {} })
    }
    for (const { name, file, info } of seeds) {
      const clone = join(directory, String(info.ino))
      if (process.platform === 'linux') {
        await copyFile(
          `/proc/self/fd/${file.fd}`,
          clone,
          constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE_FORCE,
        )
      }
      paths.set(name, clone)
    }
  } catch {
    paths.clear()
  } finally {
    await Promise.allSettled(seeds.map(seed => seed.file.close()))
  }
  return batch
}

export async function publishMatchingClone(
  input: FileHandle,
  size: bigint,
  path: string,
  destination: string,
): Promise<boolean> {
  let copy: FileHandle | undefined
  try {
    copy = await open(path, readOnly)
    const before = await copy.stat({ bigint: true })
    if (before.size !== size || size > BigInt(Number.MAX_SAFE_INTEGER) || !(await privateFile(copy, before))) return false
    const source = Buffer.allocUnsafe(Math.min(64 * 1024, Number(size)))
    const candidate = Buffer.allocUnsafe(source.length)
    for (let position = 0; position < Number(size); position += source.length) {
      const length = Math.min(source.length, Number(size) - position)
      const [expected, actual] = await Promise.all([
        input.read(source, 0, length, position),
        copy.read(candidate, 0, length, position),
      ])
      if (
        expected.bytesRead !== length || actual.bytesRead !== length ||
        !source.subarray(0, length).equals(candidate.subarray(0, length))
      ) return false
    }
    await copy.sync()
    const current = await lstat(path, { bigint: true })
    if (current.dev !== before.dev || current.ino !== before.ino || current.ctimeNs !== before.ctimeNs) return false
    await link(path, destination)
    return true
  } catch {
    return false
  } finally {
    await copy?.close()
  }
}
