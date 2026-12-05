import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { objectCliEnvironment } from './helpers/object-cli-rpc.js'
import { expect, it } from 'vitest'
import { runSourceObjectCli } from './helpers/source-object-cli.js'

const probe = new URL('./helpers/guide-read-probe.mjs', import.meta.url)
async function read(root: string, args: string[], broken: string) {
  const result = await runSourceObjectCli(args, objectCliEnvironment(root, { BROKEN_GUIDE: broken }), '', 15_000, undefined, probe)
  const evidence = result.stderr.split('\n').find(line => line.startsWith('guide-reads '))
  expect(evidence, result.stderr).toBeDefined()
  return { ...result, reads: JSON.parse(evidence!.slice('guide-reads '.length)) }
}

it('reads only the requested documents from cold CLI startup, even when an unrelated guide is broken', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'guide-read-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const directory = await read(root, ['--skill'], 'modules/settings')
  expect(directory.code, directory.stderr).toBe(0)
  expect(directory.stdout).toContain('amux settings --skill')
  expect(directory.reads).toEqual(['index'])

  const mote = await read(root, ['mote', '--skill'], 'actions/agent-open')
  expect(mote.code, mote.stderr).toBe(0)
  expect(mote.stdout).toContain('amux knowledge playbook consolidate')
  expect(mote.reads).toEqual(['modules/mote', 'shared/module-command-contract'])

  const task = await read(root, ['knowledge', 'playbook', 'extract'], 'actions/browser-run')
  expect(task.code, task.stderr).toBe(0)
  expect(JSON.parse(task.stdout)).toMatchObject({ operation: 'knowledge.playbook.extract', result: { readOnly: true } })
  expect(task.reads).toEqual(['actions/knowledge-extract'])

  const broken = await read(root, ['--help', '--full', 'browser', 'run'], 'actions/browser-run')
  expect(broken.code).not.toBe(0)
  expect(broken.stderr).toContain('actions/browser-run: missing.fact')
}, 60_000)
