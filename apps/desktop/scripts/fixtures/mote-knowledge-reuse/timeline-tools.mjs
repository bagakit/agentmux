// Private in-process Files port for a synthetic home. No running Host, network or live configuration.
import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { register } from 'node:module'
import { fileURLToPath } from 'node:url'

register(new URL('../agent-promotion/source-loader.mjs', import.meta.url))
const { FileResourceOwner } = await import('../../../../host/src/file-resource.ts')
const { OrdinaryWorkspaceFiles } = await import('../../../../host/src/ordinary-files.ts')
const { memoryIndexForLaunch, manageKnowledgeMemory } = await import('../../../../../packages/core/src/knowledge-memory.ts')
const { correctKnowledge } = await import('../../../../../packages/core/src/knowledge-correction.ts')
const { reviewKnowledgeMemory } = await import('../../../../../packages/core/src/knowledge-memory-bench.ts')
const { parseAgentMuxCliInvocation } = await import('../../../../../packages/core/src/agentmux-cli-commands.ts')

export function fixtureOwner(path) {
  const workspace = { id: 'fixture', hostId: 'local', kind: 'folder', path }
  const zone = { zoneId: 'original', workspaceId: workspace.id, hostId: 'local', directoryPath: path, kind: 'directory' }
  return new FileResourceOwner({ catalog: async () => ({ zones: [zone], bindings: [] }),
    workspace: id => id === workspace.id ? workspace : undefined, files: new OrdinaryWorkspaceFiles() })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cwd, dir, access, ...args] = process.argv.slice(2)
  if (args.includes('--help') || args.includes('--skill') || (args[0] === 'knowledge' && args[1] === 'playbook')) {
    process.argv.splice(2, 3)
    await import('../../../../../packages/core/src/agentmux.ts')
  } else await delegate(cwd, dir, access, args)
}

async function delegate(cwd, dir, access, args) {
  const owner = fixtureOwner(cwd)
  const log = text => appendFile(join(dir, 'calls'), text + '\n')
  const client = { async call(method, p) {
    if (method === 'file.read') {
      await log('read ' + p.path)
      return owner.read(p)
    }
    await log('attempt ' + p.path)
    if (access !== 'write' || method !== 'file.write' || !['MEMORY.md','refs/dispatch.md'].includes(p.path)) throw Error('Outside exercise authority')
    const receipt = await owner.write(p)
    await log(receipt.result.status + ' ' + p.path + (p.path === 'MEMORY.md' ? ' ' + memoryIndexForLaunch(p.content).split('\n')[1] : ''))
    return receipt
  } }
  const { command: { method }, params } = await parseAgentMuxCliInvocation(args)
  const result = method === 'file.read' ? await client.call(method, params) : method === 'knowledge.memory'
    ? await manageKnowledgeMemory(client, params) : method === 'knowledge.dream' ? await reviewKnowledgeMemory(client, params)
      : method === 'knowledge.correct' && params.mode === 'check' ? await correctKnowledge(client, params) : null
  if (!result) throw Error('Outside exercise authority')
  const ok = method === 'file.read' || ['current','withdrawn','candidate','unchanged'].includes(result.status) ||
    (result.status === 'pending' && params.action === 'begin')
  console.log(JSON.stringify({ ok, operation: method, result }))
  if (!ok) process.exitCode = 1
}
