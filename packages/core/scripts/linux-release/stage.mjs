// Stages this release's Core with the same program the App's Core upgrade runs on
// a remote Host, so a first install and later in-app upgrades share one layout:
// <state>/core-releases/<digest>/ with deployment.json and launcher/amux.
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const options = {}
for (let index = 2; index < process.argv.length; index += 2) {
  const name = process.argv[index], value = process.argv[index + 1]
  if (!['--core', '--state', '--node'].includes(name) || !value || !isAbsolute(value)) {
    process.stderr.write('stage.mjs --core DIR --state DIR --node FILE (absolute paths)\n'); process.exit(2)
  }
  options[name.slice(2)] = value
}
if (!options.core || !options.state || !options.node) { process.stderr.write('stage.mjs requires --core, --state and --node\n'); process.exit(2) }

const deployment = JSON.parse(readFileSync(join(options.core, 'deployment.json'), 'utf8'))
const releases = join(options.state, 'core-releases'), current = join(releases, 'current')
const release = join(releases, deployment.digest)
const present = path => lstatSync(path, { throwIfNoEntry: false }) !== undefined

// A failed first selection can leave this exact candidate staged. Neither it nor
// an unfinished staging directory proves an earlier installation on its own.
function hasPriorInstallation() {
  const records = ['semantic-runtime.json', 'agent-creation-identity.json', 'agent-sessions.json', 'agent-sessions.sqlite',
    'agent-sessions.json.sqlite-identity', 'agent-sessions.json.sqlite-identity.original',
    'agentmux-devices.json', 'agentmux-devices-operations.jsonl', 'agentmux-relay-keypair.json', 'mesh-network.json']
  if (records.some(name => present(join(options.state, name)))) return true
  for (const source of ['agent-creation-trusted-sources', 'agent-message-trusted-sources']) {
    const directory = join(options.state, source)
    if (present(directory) && readdirSync(directory).some(name => name.endsWith('.json'))) return true
  }
  return present(releases) && readdirSync(releases, { withFileTypes: true }).some(entry =>
    entry.isDirectory() && entry.name !== deployment.digest && /^[a-f0-9]{64}$/.test(entry.name))
}

const hadCurrent = existsSync(current)
const priorInstallation = hadCurrent || hasPriorInstallation()
// Recreating a dangling link's own target would make it active even without a selection.
if (!hadCurrent && priorInstallation && present(current) && resolve(releases, readlinkSync(current)) === release) {
  process.stderr.write('The original Core release link is broken. Restore the original release before staging its target.\n')
  process.exit(1)
}
const params = {
  stateDirectory: options.state, node: options.node, digest: deployment.digest, operationId: `install-${randomUUID()}`,
  archive: readFileSync(join(options.core, 'core.tar.gz')).toString('base64'), archiveDigest: deployment.archiveDigest, files: deployment.files
}
const program = join(dirname(fileURLToPath(import.meta.url)), 'stage-core.cjs')
const result = spawnSync(options.node, [program], { input: JSON.stringify(params), encoding: 'utf8', maxBuffer: 1024 * 1024 })
if (result.status !== 0) {
  process.stderr.write(`AgentMux Core staging failed.\n${result.stderr || result.error?.message || ''}\n`); process.exit(1)
}
const staged = JSON.parse(result.stdout.trim())
if (staged.digest !== deployment.digest || staged.releaseDirectory !== release || staged.remoteCommand !== join(release, 'launcher', 'amux')) {
  process.stderr.write('AgentMux Core staging returned a receipt for another release.\n'); process.exit(1)
}
// A first install names its release for the entry and restart. Once a release is named,
// only a confirmed App Core upgrade moves the pointer; a rerun only stages.
if (!existsSync(current)) {
  if (priorInstallation || hasPriorInstallation()) {
    process.stderr.write('Core staged only. The original release is unconfirmed. Restore the original current link and use the verified Core upgrade.\n')
    process.exit(1)
  }
  const selected = spawnSync(options.node, [join(dirname(fileURLToPath(import.meta.url)), 'select-core.cjs')],
    { input: JSON.stringify({ stateDirectory: options.state, digest: deployment.digest, operationId: params.operationId }), encoding: 'utf8' })
  if (selected.status !== 0 || JSON.parse(selected.stdout.trim()).current !== deployment.digest) {
    process.stderr.write(`AgentMux Core could not name the installed release.\n${selected.stderr || ''}\n`); process.exit(1)
  }
}
process.stdout.write(release + '\n')
