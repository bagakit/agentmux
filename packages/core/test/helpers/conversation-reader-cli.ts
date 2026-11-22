import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { copyFile, glob, mkdir, mkdtemp, readFile, readdir, rm, symlink } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { build } from 'esbuild'
import { objectCliEnvironment, type CliResult } from './object-cli-rpc.js'

/** Compile the original CLI and its conversation DTO owner from the same checkout. */
export async function conversationReaderCli(socketRoot: string) {
  const directory = await mkdtemp(join(tmpdir(), 'conversation-reader-cli-'))
  const root = resolve(import.meta.dirname, '../../../..'), core = join(root, 'packages/core'), semantics = join(root, 'packages/conversation')
  const source = join(core, 'src'), modules = join(directory, 'node_modules'), scope = join(modules, '@agentmux')
  const conversation = join(scope, 'conversation')
  // Match the production ESM layout. Flattening its top-level-await cycles into
  // an esbuild bundle can produce an invalid synchronous module initializer.
  try {
    const entries: { in: string; out: string }[] = []
    for (const [packageSource, output] of [[source, join(directory, 'dist')], [join(semantics, 'src'), join(conversation, 'dist')]] as const) {
      for await (const file of glob('**/*.ts', { cwd: packageSource })) if (!file.endsWith('.d.ts')) {
        entries.push({ in: join(packageSource, file), out: relative(directory, join(output, file.slice(0, -3))) })
      }
    }
    await build({ entryPoints: entries, outdir: directory, platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent', plugins: [{
      name: 'original-cli-module-sources', setup(builder) { builder.onLoad({ filter: /\.ts$/ }, async args => {
        const contents = await readFile(args.path, 'utf8')
        if (process.env.AGENTMUX_RESILIENCE_CLI_LOADED) appendFileSync(process.env.AGENTMUX_RESILIENCE_CLI_LOADED,
          JSON.stringify({ path: relative(root, args.path), sha256: createHash('sha256').update(contents).digest('hex'), kind: 'cli-compiled-source' }) + '\n')
        return { contents, loader: 'ts' }
      }) }
    }] })
    for await (const file of glob('**/*.json', { cwd: source })) { const to = join(directory, 'dist', file); await mkdir(dirname(to), { recursive: true }); await copyFile(join(source, file), to) }
    await copyFile(join(core, 'package.json'), join(directory, 'package.json'))
    await copyFile(join(semantics, 'package.json'), join(conversation, 'package.json'))
    await symlink(join(semantics, 'node_modules'), join(conversation, 'node_modules'), 'dir')
    const installed = join(core, 'node_modules')
    for (const name of await readdir(installed)) if (name !== '@agentmux') await symlink(join(installed, name), join(modules, name), 'dir')
    for (const name of await readdir(join(installed, '@agentmux'))) if (name !== 'conversation') await symlink(join(installed, '@agentmux', name), join(scope, name), 'dir')
  } catch (error) {
    await rm(directory, { recursive: true, force: true })
    throw error
  }
  const entry = join(directory, 'dist/agentmux.js')
  const start = (args: readonly string[]) => spawn(process.execPath, [entry, ...args], {
    env: objectCliEnvironment(socketRoot), stdio: ['pipe', 'pipe', 'pipe']
  })
  return {
    close: () => rm(directory, { recursive: true, force: true }),
    start,
    run: (args: readonly string[], stdin = '') => new Promise<CliResult>((resolve, reject) => {
      const child = start(args)
      let stdout = '', stderr = ''
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(Error('Private original CLI observation exceeded the test deadline')) }, 15000)
      child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8')
      child.stdout.on('data', data => { stdout += data }); child.stderr.on('data', data => { stderr += data })
      child.on('error', error => { clearTimeout(timer); reject(error) })
      child.on('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }) })
      child.stdin.end(stdin)
    })
  }
}
