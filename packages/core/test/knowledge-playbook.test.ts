import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { getAmuxProtocolTemplate } from '../src/amux-protocol.js'
import { objectCliEnvironment } from './helpers/object-cli-rpc.js'
import { runSourceObjectCli } from './helpers/source-object-cli.js'

let root: string
beforeAll(async () => { root = await mkdtemp(join(tmpdir(), 'amux-playbook-')) })
afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }) })
const run = (...args: string[]) => runSourceObjectCli(['--endpoint', 'unix:' + join(root, 'absent.sock'), ...args], objectCliEnvironment(root))
const steps = {
  extract: ['what did the Agent actually do', 'With only requests or plans'],
  compare: ['If it already covers the lesson', 'the observation that would distinguish it',
    'A one-time override leaves the default intact', 'restore withdrawn material only on new explicit authority'],
  method: ['What did the user choose', 'what did the task require', 'how to tell if it helped'],
  integrate: ['With no new value or no permission, leave the files unchanged',
    'remove the recall text within scope', 'Save and read back the original note before changing navigation',
    'Correct stale summaries and scope even if the path stays the same',
    'Report a partial save if only one change succeeded'],
  cooling: ['Never cool a live rule', 'In review use mode check only'],
  verify: ['Verify each saved version on the exact resource', 'Memory and correct already read back their writes']
}
const stages: Record<string, string[]> = {
  consolidate: Object.keys(steps), extract: ['extract', 'compare', 'method'],
  learn: ['compare', 'integrate', 'verify'], dream: ['extract', 'compare', 'method', 'cooling', 'verify']
}

it('discovers only the requested knowledge procedure and returns its exact ordered stages offline', async () => {
  const guide = await run('knowledge', '--skill')
  const help = await run('knowledge', 'playbook', '--help')
  expect(guide.code, guide.stderr).toBe(0)
  expect(help.code, help.stderr).toBe(0)
  const command = await run('knowledge', 'correct', '--help')
  expect(command.code, command.stderr).toBe(0)
  expect(command.stdout).toContain('expectedRevision')
  expect(command.stdout).toContain('mode:"check"|"apply"')
  expect(guide.stdout).toContain('amux knowledge correct --help')
  expect(guide.stdout).toContain('link directly to its current owner')
  expect(guide.stdout.split(getAmuxProtocolTemplate('knowledge-consolidation', 'lookup'))).toHaveLength(2)
  expect(guide.stdout).toContain('Never substitute a superseded draft')
  const fragments = Object.entries(steps).map(([step, requirements]) => {
    const fragment = getAmuxProtocolTemplate('knowledge-consolidation', step)
    expect(guide.stdout).not.toContain(fragment)
    for (const requirement of requirements) expect(fragment).toContain(requirement)
    return { step, fragment }
  })
  for (const [name, expected] of Object.entries(stages)) {
    for (const text of [guide.stdout, help.stdout]) expect(text).toContain('amux knowledge playbook ' + name)
    const response = await run('knowledge', 'playbook', name)
    expect(response.code, response.stderr).toBe(0)
    const receipt = JSON.parse(response.stdout)
    expect(receipt).toMatchObject({ ok: true, operation: 'knowledge.playbook.' + name, result: { readOnly: true, format: 'markdown' } })
    const document = receipt.result.document as string
    let previous = -1
    for (const { step, fragment } of fragments) {
      const active = expected.includes(step)
      expect(document.split(fragment).length - 1, name + '/' + step).toBe(active ? 1 : 0)
      if (active) {
        expect(document.indexOf(fragment)).toBeGreaterThan(previous)
        previous = document.indexOf(fragment)
      }
    }
    expect(document.includes('Approval of an older draft cannot reverse a withdrawal')).toBe(name === 'learn')
    expect(document.includes('Never change live notes for a trial')).toBe(name === 'dream')
    expect(document.includes('Copy the exact list lines to sibling HISTORY.md')).toBe(name === 'consolidate')
    if (name === 'dream') {
      expect(document).toContain('first delivery')
      expect(document).toContain('its verified outcome')
      expect(document).toContain('a method proposal, never a user decision or ticket')
      expect(document).toContain('a nearby exception and a later correction under both methods')
      expect(document).toContain('finish without a draft')
      expect(document).toContain('Never invent a ticket')
      expect(document).toContain('If the original is already correct')
    }
    if (name === 'consolidate') {
      expect(document).toContain('Update the relevant existing note when a conclusion changes')
      expect(document).toContain('refresh its short index links')
      expect(document).toContain('reuse the ticket after checking the source')
      expect(document).toContain('draft:null')
      expect(document).toContain('Do not mirror project files')
    }
  }
  expect(await readdir(root)).toEqual([])
}, 45000)

it('links both module skills to the same offline procedure without inspecting personal notes', async () => {
  for (const module of ['knowledge', 'browser']) {
    const guide = await run(module, '--skill')
    expect(guide.code, guide.stderr).toBe(0)
    expect(guide.stdout).toContain('amux knowledge playbook site')
  }
  const response = await run('knowledge', 'playbook', 'site')
  expect(response.code, response.stderr).toBe(0)
  const { result } = JSON.parse(response.stdout)
  expect(result.readOnly).toBe(true)
  expect(result.document).toContain('amux knowledge site read --hostname')
  expect(result.document).toContain('amux knowledge site write --input -')
  expect(await readdir(root)).toEqual([])
}, 30000)

it('rejects an unknown stage, extra input or a remote target for a local playbook', async () => {
  for (const args of [['knowledge', 'playbook', 'unknown'], ['knowledge', 'playbook', 'learn', 'extra'],
    ['--source-host', 'remote', 'knowledge', 'playbook', 'consolidate']]) {
    const response = await run(...args)
    expect(response.code).not.toBe(0)
    expect(response.stdout + response.stderr).not.toContain('absent.sock')
    if (args[0] === '--source-host') expect(response.stdout + response.stderr).toContain('INVALID_CLI_ARGUMENT')
  }
}, 30000)
