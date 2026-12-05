import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, resolve as resolvePath } from 'node:path'
import type { CliResult } from './object-cli-rpc.js'

/** Execute the real CLI parser and transport from source, without a dist artifact.
 * This deliberately does not qualify the compiled or installed launcher. */
export async function runSourceObjectCli(args: readonly string[], env: NodeJS.ProcessEnv, stdin = '', timeoutMs = 15_000, sourceLoader?: URL, preload?: URL): Promise<CliResult> {
  const directory = dirname(fileURLToPath(import.meta.url))
  const loader = sourceLoader ?? pathToFileURL(resolvePath(directory, '../../../../apps/desktop/scripts/fixtures/performance-failure-evidence/source-loader.mjs'))
  const entry = resolvePath(directory, '../../src/agentmux.ts')
  const registration = `import { register } from 'node:module'; register(${JSON.stringify(loader.href)}, ${JSON.stringify(import.meta.url)});`
  return await new Promise<CliResult>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(registration), ...(preload ? ['--import', preload.href] : []), entry, ...args],
      { env, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Private source CLI exceeded its bounded test deadline.')) }, timeoutMs)
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8')
    child.stdout.on('data', text => { stdout += text }); child.stderr.on('data', text => { stderr += text })
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }) })
    child.stdin.end(stdin)
  })
}
