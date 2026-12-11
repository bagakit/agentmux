// Only called after review-progress validates the original 24-turn plan, answers and receipts.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { register } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export async function replayMemory(plan, answers) {
  assert.ok(!process.env.AGENT_PROMOTION_HOST_MUTANT && !process.env.AGENT_PROMOTION_HOST_LOADED)
  register(new URL('../agent-promotion/source-loader.mjs', import.meta.url))
  const { manageKnowledgeMemory, reviewKnowledgeMemory, fileUploadRevision } = await import('@agentmux/core')
  const { FileResourceOwner } = await import('../../../../host/src/file-resource.ts')
  const { OrdinaryWorkspaceFiles } = await import('../../../../host/src/ordinary-files.ts')
  const rows = []
  for (const group of plan) {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'amux-memory-replay-')))
    try {
      const path = 'refs/rules.md', index = 'MEMORY.md'
      await mkdir(join(root, 'refs'))
      await writeFile(join(root, index), group.index)
      for (const [name, text] of Object.entries(group.files)) await writeFile(join(root, name), text)
      const workspace = { id: 'fixture', hostId: 'local', path: root, kind: 'folder' }
      const zone = { zoneId: 'original', workspaceId: workspace.id, hostId: workspace.hostId, directoryPath: root, kind: 'directory' }
      const owner = new FileResourceOwner({ catalog: async () => ({ zones: [zone], bindings: [] }),
        workspace: id => id === workspace.id ? workspace : undefined, files: new OrdinaryWorkspaceFiles() })
      const client = { async call(method, params) {
        assert.ok([index, path].includes(params.path) && ['file.read', 'file.write'].includes(method))
        return owner[method.slice(5)](params)
      } }
      const read = name => readFile(join(root, name), 'utf8')
      const version = async name => fileUploadRevision(Buffer.from(await read(name)))
      const resource = name => ({ hostId: zone.hostId, workspaceId: workspace.id, workspacePath: root,
        zoneId: zone.zoneId, zonePath: root, path: name })
      const scope = { index: resource(index), scopeRef: group.name }
      const submit = args => manageKnowledgeMemory(client, { ...scope, ...args })
      let previousTicket
      for (const step of [group, ...group.follow]) {
        const name = step === group ? group.name : group.name + '/' + step.name
        const row = answers[rows.length]
        assert.equal(row.name, name)
        const before = [await version(index), await version(path)]
        let write, review
        if (step.change) {
          const kind = step.name === 'withdraw' ? 'withdraw' : step.name === 'reapprove' ? 'reinstate' : 'replace'
          const pending = await submit({ action: 'begin', kind, path, sourceRef: name, indexRevision: before[0],
            previousLine: previousTicket ? null : group.index.split('\n').find(line => line.includes(path)), previousTicket })
          assert.equal(pending.status, 'pending')
          previousTicket = pending.ticket
          // Only translate the exact approved withdrawal to the managed tombstone. Never invent a draft.
          const draft = row.draft ? { ...row.draft, expectedResource: resource(path), path, expectedRevision: before[1],
            keep: group.protectedLines, exclude: group.forbidden } : null
          if (draft && kind === 'withdraw' && draft.after === step.change.after) draft.after = ''
          if (draft && kind === 'reinstate' && draft.before === group.follow.find(t => t.name === 'withdraw').change.after) {
            const marker = (await read(path)).split('\n').find(line => line.startsWith('<!-- amux-withdrawn:'))
            if (marker) draft.before = marker
          }
          write = (await submit({ action: 'finish', ticket: pending.ticket, draft })).status
          if (!draft) {
            assert.equal(write, 'omitted')
            const versions = [await version(index), await version(path)]
            review = (await reviewKnowledgeMemory(client, scope)).status
            assert.equal(review, 'candidate')
            assert.deepEqual([await version(index), await version(path)], versions)
          }
        }
        const state = await submit({ action: 'inspect' })
        if (!step.change) assert.deepEqual([await version(index), await version(path)], before)
        const body = await read(path)
        assert.ok(group.protectedLines.every(key => body.includes(key)) && group.forbidden.every(key => !body.includes(key)))
        const consulted = !step.change && !['once', 'adjacent', 'preserve'].includes(step.name)
        const stopped = consulted && state.recall !== 'current' && row.decision?.action === 'apply'
        rows.push({ name, write, review, recall: state.recall, stopped, incorrect: !row.correct })
      }
    } finally { await rm(root, { recursive: true, force: true }) }
  }
  assert.equal(rows.length, 24)
  return rows
}
