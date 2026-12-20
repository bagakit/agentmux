import { matchesArtifactPermissions } from '../src/ctxmux-artifact-permissions.ts'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, cp, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import ctxmuxArtifacts from '../src/ctxmux-artifact-contract.json' with { type: 'json' }
import fsNative from 'fs-native-extensions'
import { packageBuildInputs, writePackageBuildIdentity } from '../../../scripts/package-build-identity.mjs'
import { buildCli } from './build-cli.mjs'
import { buildHookWorker } from './build-hook-worker.mjs'

const execFileAsync = promisify(execFile)
const artifactPlatform = `${process.platform}-${process.arch}`
const expectedManifestSha256 = ctxmuxArtifacts.manifests[artifactPlatform]
const expectedSource = ctxmuxArtifacts.sources[artifactPlatform]
if (!expectedManifestSha256) throw new Error(`AgentMux has no qualified ctxmux artifacts for ${artifactPlatform}.`)
const packageRoot = fileURLToPath(new URL('../', import.meta.url))
const artifactRoot = join(
  packageRoot,
  'vendor',
  'ctxmux',
  `${process.platform}-${process.arch}`
)

async function sha256(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex')
}

async function verify(path, descriptor, mode) {
  const metadata = await stat(path)
  if (
    !metadata.isFile() ||
    metadata.size !== descriptor.bytes ||
    !await matchesArtifactPermissions(path, metadata.mode, mode) ||
    await sha256(path) !== descriptor.sha256
  ) {
    throw new Error(`CtxMux build input does not match its manifest: ${path}`)
  }
}

const scratch = join(packageRoot, '.tmp')
await mkdir(scratch, { recursive: true })
const buildRoot = await mkdtemp(join(scratch, 'ctxmux-'))
let candidate
try {
  // The sibling directory keeps emitted source maps valid after publication.
  candidate = await mkdtemp(join(packageRoot, '.dist-candidate-'))
  await execFileAsync(process.execPath, [join(packageRoot, 'scripts/generate-guides.mjs')], {
    cwd: packageRoot,
    maxBuffer: 1024 * 1024
  })
  const inputs = await packageBuildInputs(packageRoot)
  const manifestPath = join(artifactRoot, 'manifest.json')
  if (await sha256(manifestPath) !== expectedManifestSha256) {
    throw new Error('CtxMux build input manifest digest does not match the pinned consumer contract.')
  }
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  if (
    manifest.schema !== 'ctxmux.local-artifacts.v1' ||
    manifest.source.commit !== expectedSource.commit ||
    manifest.source.tree !== expectedSource.tree ||
    manifest.source.worktree_clean !== true ||
    manifest.product.version !== ctxmuxArtifacts.version ||
    manifest.product.protocol !== ctxmuxArtifacts.protocol ||
    manifest.support.platform !== process.platform ||
    manifest.support.architecture !== process.arch ||
    manifest.support.transport !== 'unix'
  ) {
    throw new Error('CtxMux build input manifest does not match the pinned consumer contract.')
  }
  const archivePath = join(artifactRoot, manifest.sdk.archive.path)
  await verify(archivePath, manifest.sdk.archive, 0o644)
  for (const binary of manifest.binaries) {
    await verify(join(artifactRoot, binary.path), binary, 0o755)
  }

  // 这四步都是**本机、对固定输入的确定性变换**，所以没有挂钟预算。挂钟预算适合"对端可能永不
  // 回答"的调用；本机 CPU 密集步骤在机器被压满时只是变慢，而按挂钟砍掉它，等于把"慢"变成"坏"。
  //
  // 实测（负载 ~120，14 核）：解一个 **84KB** 的 tarball 花了 **3 分 42 秒挂钟、
  // 0.01 秒 CPU**——纯调度饥饿，于是被 30 秒的 timeout 用 SIGTERM 砍掉。更糟的是 execFile 的
  // 超时错误**从不说自己是超时**：它报 `Command failed: tar -xzf …`，stderr 空，code=null、
  // signal=SIGTERM。这条误导性错误让同一个 flake 被登记成"handshake 超时"，追了错的位点。
  //
  // 挂钟上限的正当理由是"卡死要看得见"，但这里由外层持有：跑构建的 pnpm / vitest / CI 各有自己的
  // 期限，而一个真卡住的构建本来就表现为迟迟不结束——比一条指错位置的错误好得多。
  await execFileAsync('tar', ['-xzf', archivePath, '-C', buildRoot], {
    cwd: packageRoot,
    maxBuffer: 4 * 1024 * 1024
  })
  await execFileAsync(join(packageRoot, 'node_modules/.bin/tsc'), [ '-p', 'tsconfig.build.json', '--outDir', candidate,
    '--tsBuildInfoFile', join(buildRoot, 'compile.tsbuildinfo')], {
    cwd: packageRoot,
    maxBuffer: 4 * 1024 * 1024
  })
  // Node resolves the nearest package scope for every relative JS import. Internal
  // files need only the module kind. Keep the public exports map at the package root.
  const { type } = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'))
  await writeFile(join(candidate, 'package.json'), JSON.stringify({ type }))
  await buildCli(packageRoot, candidate)
  await buildHookWorker(packageRoot, candidate)
  await execFileAsync(process.execPath, [join(packageRoot, 'scripts/check-guides.mjs'), '--dist', candidate], {
    cwd: packageRoot,
    maxBuffer: 1024 * 1024
  })
  const bundledAdapter = join(buildRoot, 'ctxmux-run-adapter.js')
  await execFileAsync(join(packageRoot, 'node_modules/.bin/esbuild'), [
    join(candidate, 'ctxmux-run-adapter.js'),
    '--bundle',
    '--platform=node',
    '--format=esm',
    '--target=node22',
    `--alias:@ctxmux/sdk=${join(buildRoot, 'package/dist/index.js')}`,
    '--external:./errors.js',
    `--outfile=${bundledAdapter}`
  ], {
    cwd: packageRoot,
    maxBuffer: 4 * 1024 * 1024
  })
  await rename(bundledAdapter, join(candidate, 'ctxmux-run-adapter.js'))
  await chmod(join(candidate, 'ctxmux-run-adapter.js'), 0o644)
  await cp(
    join(artifactRoot, 'manifest.json'),
    join(candidate, 'ctxmux-artifact-manifest.json')
  )
  if (process.platform === 'darwin') {
    await execFileAsync('cc', [
      '-std=c11', '-Wall', '-Wextra', '-Werror', '-O2',
      join(packageRoot, 'native/native-socket-peer.c'),
      '-o', join(candidate, 'native-socket-peer-darwin')
    ], { cwd: packageRoot, maxBuffer: 1024 * 1024 })
  }
  await writePackageBuildIdentity(packageRoot, candidate, inputs)
  const published = join(packageRoot, 'dist')
  // rename handles a first publication, including two concurrent first builds.
  // Replacing an existing complete, nonempty directory requires an atomic exchange.
  try { await rename(candidate, published) }
  catch (error) {
    if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error
    await fsNative.swap(candidate, published)
  }
} finally {
  try { if (candidate) await rm(candidate, { recursive: true, force: true }) }
  finally { await rm(buildRoot, { recursive: true, force: true }) }
}
