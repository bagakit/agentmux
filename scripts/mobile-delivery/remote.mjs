import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { text } from 'node:stream/consumers'

export async function remote(target, script, input) {
  if (!/^[a-zA-Z0-9][\w.-]*$/.test(target.ssh)) throw new Error('Expected a saved SSH alias')
  const program = await readFile(new URL(script, import.meta.url), 'utf8')
  const args = ['-oBatchMode=yes', '-oStrictHostKeyChecking=yes', '-oClearAllForwardings=yes', '-oConnectTimeout=12']
  if (target.direct) args.push('-oProxyCommand=none')
  const asOwner = script === 'publish.py' && input.kind === 'gateway' && target.user
  if (asOwner && !/^[a-z_][a-z0-9_-]*$/.test(asOwner)) throw Error('Invalid service user')
  const command = (asOwner ? `runuser -u ${asOwner} -- ` : '') + 'python3 -I -c ' + "'" + program.replaceAll("'", "'\\''") + "'"
  const child = spawn('ssh', [...args, target.ssh, command], { stdio: ['pipe', 'pipe', 'inherit'] })
  const [code, output] = await Promise.all([
    new Promise((resolve, reject) => child.once('error', reject).once('close', resolve)),
    text(child.stdout), pipeline([JSON.stringify(input)], child.stdin)
  ])
  if (code !== 0) throw new Error('Remote result unconfirmed. Inspect before continuing.')
  return JSON.parse(output)
}
