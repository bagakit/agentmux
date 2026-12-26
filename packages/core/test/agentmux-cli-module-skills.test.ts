import { getAmuxProtocolTemplate } from '../src/amux-protocol.js'
import { browserProgramGuide } from '../src/agentmux-cli-browser-guide.js'
import { guideActionsAgentOpen, guideSharedDiagnostic, guideActionsAgentNative, guideSharedSpatial, guideActionsBrowserTargets, guideActionsBrowserTask } from '../src/generated/agentmux-guides.js'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AGENTMUX_CLI_COMMANDS, parseAgentMuxCliInvocation } from '../src/agentmux-cli-commands.js'
import { agentMuxBaseSkill, agentMuxCommandHelp } from '../src/agentmux-cli-help.js'
import { agentMuxCliModuleCatalog, agentMuxModuleSkill, agentMuxModuleSkillEntry, agentMuxPlaybook } from '../src/agentmux-cli-module-skills.js'
import { goalRoleGuidance, goalRoleGuidanceContract } from '../src/goal-role-guidance.js'
import { AGENTMUX_AGENT_MESSAGING_GUIDANCE } from '../src/agent-messaging-guidance.js'
import { browserPageCapabilityNames } from '../src/browser-page-capability.js'
import { ObjectCliProbe, objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'

let root: string
let server: Server
let connections = 0
let originalFiles: string[]
let endpoint: string
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'amux-skills-'))
  const socket = join(root, 'read-trap.sock')
  await writeFile(join(root, 'original-user-draft.txt'), 'Retain the original user material.\n')
  server = createServer(stream => { connections++; stream.destroy() })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(socket, resolve) })
  endpoint = `unix:${socket}`
  originalFiles = (await readdir(root, { recursive: true })).sort()
})
afterAll(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  if (root) await rm(root, { recursive: true, force: true })
})

const run = (args: readonly string[]) => runCompiledObjectCli(args, objectCliEnvironment(root, {
  // Local guidance must not need complete managed credentials, even with an endpoint present.
  AGENTMUX_AGENT_SESSION_ID: 'original-session-without-capability'
}))

describe('local progressive AgentMux module skills', () => {
  it('covers the nonempty actual command roots with owned guidance and discoverable leaf help', () => {
    const roots = [...new Set(AGENTMUX_CLI_COMMANDS.map(command => command.method.split('.')[0]!))]
    expect(roots.length).toBeGreaterThan(1)
    expect(roots).toContain('goal')
    expect(roots).toContain('browser')
    const catalog = agentMuxCliModuleCatalog()
    expect(catalog.map(module => module.root)).toEqual(roots)
    for (const module of catalog) {
      expect(module.summary.length).toBeGreaterThan(0)
      expect(module.roles.length).toBeGreaterThan(0)
      expect(module.when.length).toBeGreaterThan(0)
      expect(module.summary).not.toContain('unavailable')
      expect(module.readCommand).toBe(`amux ${module.root} --skill`)
      expect(agentMuxModuleSkillEntry(module.root)).toBe(module.readCommand)
      const document = agentMuxModuleSkill(module.root)
      expect(document).not.toBeNull()
      expect(document).toContain(`name: amux-${module.root}\n`)
      expect(document).toContain(`# ${module.root} module`)
      expect(document).toContain('## Current command contract')
      expect(document).toContain(`amux ${module.root} --help`)
    }
    expect(AGENTMUX_CLI_COMMANDS.length).toBeGreaterThan(roots.length)
    for (const command of AGENTMUX_CLI_COMMANDS) {
      const help = agentMuxCommandHelp(command.method)
      expect(help, command.method).toContain(command.summary)
      const owner = /^space\.mote\.(group|direct)\./u.test(command.method) ? 'mote' : command.method.split('.')[0]
      expect(help, command.method).toContain(`Module guide (local, read-only): amux ${owner} --skill`)
    }
  })

  it('routes short domain entries to complete purpose-specific contracts without eager handbooks', () => {
    const roots = agentMuxCliModuleCatalog().map(module => module.root)
    expect(roots.length).toBeGreaterThan(1)
    expect(agentMuxBaseSkill()).toContain('if you know the domain, skip this directory')
    for (const full of [AGENTMUX_AGENT_MESSAGING_GUIDANCE, guideSharedSpatial.text, guideActionsAgentNative.text, guideActionsAgentOpen.text])
      expect(agentMuxBaseSkill()).not.toContain(full)
    for (const root of roots) {
      const document = agentMuxModuleSkill(root)!
      if (root !== 'message') expect(document, root).not.toContain(AGENTMUX_AGENT_MESSAGING_GUIDANCE)
      if (root !== 'space') expect(document, root).not.toContain(guideSharedSpatial.text)
    }
    expect(agentMuxModuleSkill('message')).toContain(AGENTMUX_AGENT_MESSAGING_GUIDANCE)
    expect(agentMuxModuleSkill('space')).toContain(guideSharedSpatial.text)
    expect(agentMuxModuleSkill('system')).toContain(guideSharedDiagnostic.text)
    const agent = agentMuxModuleSkill('agent')!
    for (const route of ['amux message --skill', 'amux agent native --help', 'amux agent open --help'])
      expect(agent).toContain(route)
    expect(agent).not.toContain(guideActionsAgentNative.text)
    expect(agent).not.toContain(guideActionsAgentOpen.text)
    expect(agentMuxCommandHelp('agent.native')).toContain(guideActionsAgentNative.text)
    expect(agentMuxCommandHelp('agent.open', 'full')).toContain(guideActionsAgentOpen.text)
    const browser = agentMuxModuleSkill('browser')!
    for (const route of ['amux browser targets --help', 'amux browser run --help', 'amux browser task --help', 'amux space --skill'])
      expect(browser).toContain(route)
    for (const guide of [browserProgramGuide(), guideActionsBrowserTargets.text, guideActionsBrowserTask.text])
      expect(browser).not.toContain(guide)
    expect(agentMuxCommandHelp('browser.targets', 'full')).toContain(guideActionsBrowserTargets.text)
    expect(agentMuxCommandHelp('browser.task', 'full')).toContain(guideActionsBrowserTask.text)
    const program = agentMuxCommandHelp('browser.run', 'full')!
    expect(program).toContain(browserProgramGuide())
    for (const effect of ['observe', 'act', 'wait', 'navigate'] as const)
      for (const name of browserPageCapabilityNames(effect)) expect(program).toContain(name)
    const file = agentMuxModuleSkill('file')!
    for (const route of ['amux file write --help', 'amux file restore --help', 'amux file undo --help']) expect(file).toContain(route)
    expect(file).not.toContain('noteConflictUnavailable')
    expect(agentMuxCommandHelp('file.write')).toContain('noteConflictUnavailable')
    expect(agentMuxCommandHelp('file.restore')).toContain('contentUnavailable')
    expect(agentMuxCommandHelp('file.undo')).toContain('For a confirmed original creation batch')
  })

  it('actual compiled CLI reads every selected module locally without connecting or creating work', async () => {
    const catalog = agentMuxCliModuleCatalog()
    expect(catalog.length).toBeGreaterThan(1)
    for (const module of catalog) {
      const result = await run(['--endpoint', endpoint, module.root, '--skill'])
      expect(result.code, module.root + ': ' + result.stderr).toBe(0)
      expect(result.stderr).toBe('')
      expect(result.stdout).toContain(`name: amux-${module.root}\n`)
      expect(result.stdout).toContain(module.summary)
      expect(result.stdout.trim()).toBe(agentMuxModuleSkill(module.root)!.trim())
    }
    expect(connections).toBe(0)
    expect((await readdir(root, { recursive: true })).sort()).toEqual(originalFiles)
  }, 30_000)

  it('actual Note discovery exposes safe editing before detailed shared-file contracts', async () => {
    const [entry, note, file] = await Promise.all([
      run(['--endpoint', endpoint, 'notebook', '--skill']),
      run(['--endpoint', endpoint, '--help', '--full', 'notebook']),
      run(['--endpoint', endpoint, 'file', '--skill'])
    ])
    for (const result of [entry, note, file]) expect(result.code, result.stderr).toBe(0)
    const path = entry.stdout.replace(/\s+/gu, ' ')
    for (const step of ['notebook inspect --note NOTE_ID --content', 'notebook graph --note NOTE_ID',
      'file read --help and file write --help', 'exact base body and original operation ID',
      'No page needs to be open or Space activated', 'Confirm the body write',
      'keep the original request, operation/event IDs and drafts', 'never automatically resend a write']) expect(path).toContain(step)
    expect(path).toContain('A shared include points to one independent Markdown file')
    expect(path).toContain('partial results do not prove missing links')
    for (const discovery of [entry.stdout, note.stdout]) {
      const guidance = discovery.replace(/\s+/gu, ' ')
      for (const contract of ['mermaid, drawio, dot/gv', 'plantuml/puml', 'original XML',
        '$expression$', '$$ delimiter lines', 'Escape literal dollars or use inline/fenced code',
        'formula source and anchors', 'render failures do not invalidate saved source',
        'Previews are client projections', 'file write', '![alternative text]', 'GFM tables',
        'file import --help', 'note-raw fence', 'static previews', 'original Note file directory']) expect(guidance).toContain(contract)
    }
    expect(entry.stdout).not.toContain('::note-include')
    expect(note.stdout.indexOf('## Edit an authorized Note')).toBeGreaterThan(-1)
    expect(note.stdout.indexOf('## Edit an authorized Note')).toBeLessThan(note.stdout.indexOf('A minimal Note body is:'))
    for (const contract of ['::note-include', 'kind: shared-block', 'Copy/hover never creates an entity', 'forwardedBlockIds', 'mode:"request"', 'mode:"shared"', 'An absent whole batch stays unknown']) expect(note.stdout).toContain(contract)
    expect(note.stdout).not.toContain('A block stays inside its original file when referenced')
    const read = AGENTMUX_CLI_COMMANDS.find(command => command.method === 'file.read')!
    expect(file.stdout).toContain('amux file read ' + read.usage)
    expect(file.stdout).toContain('amux file share --help')
    expect(file.stdout).toContain('A current matching file cannot certify')
    expect(connections).toBe(0)
    expect((await readdir(root, { recursive: true })).sort()).toEqual(originalFiles)
  })

  it('actual compiled base discovery lists roots and delegates domain guidance without connecting', async () => {
    const result = await run(['--endpoint', endpoint, '--skill'])
    expect(result.code, result.stderr).toBe(0)
    expect(result.stdout.trim()).toBe(agentMuxBaseSkill().trim())
    const roots = [...new Set(AGENTMUX_CLI_COMMANDS.map(command => command.method.split('.')[0]!))]
    expect(roots.length).toBeGreaterThan(1)
    for (const name of roots) expect(result.stdout).toContain(`amux ${name} --skill`)
    const leaves = AGENTMUX_CLI_COMMANDS.filter(command => command.method.includes('.'))
    expect(leaves.length).toBeGreaterThan(0)
    for (const command of leaves) expect(result.stdout).not.toContain('amux ' + command.method.replaceAll('.', ' ') + ' ')
    expect(result.stdout).not.toContain('## Delegation and opening playbook')
    expect(result.stdout).not.toContain('## Executor responsibilities')
    expect(result.stdout).not.toContain('Page capabilities come from the actual owner')
    expect(connections).toBe(0)
    expect((await readdir(root, { recursive: true })).sort()).toEqual(originalFiles)
  })

  it('actual Goal and Browser reads succeed against a dead endpoint before credential or Runtime checks', async () => {
    const dead = `unix:${join(root, 'never-started.sock')}`
    const goal = await run(['--endpoint', dead, 'goal', '--skill'])
    const delegations = await run(['--endpoint', dead, '--help', '--full', 'goal', 'delegations'])
    const browser = await run(['--endpoint', dead, 'browser', '--skill'])
    expect(goal.code, goal.stderr).toBe(0)
    expect(delegations.code, delegations.stderr).toBe(0)
    expect(browser.code, browser.stderr).toBe(0)
    expect(goal.stdout).toContain('goal delegations --help')
    expect(delegations.stdout).toContain(goalRoleGuidanceContract())
    expect(browser.stdout).toContain('amux browser run --help')
    const program = await run(['--endpoint', dead, '--help', '--full', 'browser', 'run'])
    expect(program.code, program.stderr).toBe(0)
    expect(program.stdout.trim()).toBe(agentMuxCommandHelp('browser.run', 'full')!.trim())
    expect(program.stdout).toContain('readResult')
    expect(program.stdout).toContain('browser inspect --operation-id')
    expect(connections).toBe(0)
    expect((await readdir(root, { recursive: true })).sort()).toEqual(originalFiles)
  })

  it('compiled playbooks keep procedures separate, resolve commands and stay local', async () => {
    const mote = await run(['--endpoint', endpoint, 'mote', '--skill'])
    expect(mote.code, mote.stderr).toBe(0)
    for (const [rootName, name, duty] of [
      ['mote', 'team', 'message dispatch open --source-message MESSAGE_ID'],
      ['mote', 'group', '## Work in a built-in Group'],
      ['mote', 'direct', '## Message another Mote privately'],
      ['mote', 'main', 'amux space mote dialogue recovery ensure --input'],
      ['mote', 'presence', 'amux space mote preferences read --input'],
      ['knowledge', 'consolidate', 'Only within existing write permission']
    ] as const) {
      expect(mote.stdout).toContain('amux ' + rootName + ' playbook ' + name)
      expect(mote.stdout).not.toContain(duty)
      const read = await run(['--endpoint', endpoint, rootName, 'playbook', name])
      expect(read.code, read.stderr).toBe(0)
      const output = JSON.parse(read.stdout)
      expect(output).toMatchObject({ ok: true, operation: rootName + '.playbook.' + name, result: { readOnly: true, format: 'markdown' } })
      expect(output.result.document).toContain(duty)
      expect(output.result.document).not.toContain('amux:generated')
    }
    expect(connections).toBe(0)
    expect((await readdir(root, { recursive: true })).sort()).toEqual(originalFiles)
  }, 30000)

  it('finds a matter from Mote and Watch and follows a single relative index link on a later visit', async () => {
    const route = 'amux mote playbook matter'
    const watch = await run(['--endpoint', endpoint, 'mote', 'playbook', 'watch'])
    expect(watch.code, watch.stderr).toBe(0)
    const mote = await run(['--endpoint', endpoint, 'mote', '--skill'])
    expect(mote.code, mote.stderr).toBe(0)
    for (const guide of [mote.stdout, JSON.parse(watch.stdout).result.document as string]) {
      expect(guide).toContain(route)
      expect(guide).not.toContain('wiki/matters/index.md')
    }
    const read = await run(['--endpoint', endpoint, 'mote', 'playbook', 'matter'])
    expect(read.code, read.stderr).toBe(0)
    const output = JSON.parse(read.stdout)
    expect(output).toMatchObject({ ok: true, operation: 'mote.playbook.matter', result: { readOnly: true, format: 'markdown' } })
    expect(connections).toBe(0)
    expect((await readdir(root, { recursive: true })).sort()).toEqual(originalFiles)

    // A handover may need both the live watch and an earlier private reply.
    const manual = output.result.document as string
    expect(manual).toContain('amux mote playbook watch')
    expect(manual).toContain('amux mote playbook main')

    // Use only the two published Markdown examples in a fresh, synthetic Home.
    const blocks = [...manual.matchAll(/~~~markdown\n([\s\S]+?)\n~~~/gu)].map(match => match[1]!)
    expect(blocks).toHaveLength(2)
    const [index, page] = blocks as [string, string]
    expect(manual).toContain('wiki/matters/index.md')
    const home = await mkdtemp(join(tmpdir(), 'amux-matter-'))
    try {
      const folder = join(home, 'wiki', 'matters')
      await mkdir(folder, { recursive: true })
      const name = 'release-window.md'
      const content = page.replace('Matter title', 'Release window')
        .replace(/(## Next check\n+)[^#]+/u, '$1Check the release decision on Thursday\n')
      await writeFile(join(folder, name), content, { flag: 'wx' })
      const listing = index.replace('Matter title', 'Release window').replace('one-pager.md', name)
      await writeFile(join(folder, 'index.md'), listing, { flag: 'wx' })
      const reopened = await readFile(join(folder, 'index.md'), 'utf8')
      const link = /\[Release window\]\(([^)]+)\)/u.exec(reopened)?.[1]
      expect(link).toBe(name)
      expect(reopened).not.toContain('Thursday')
      const record = await readFile(join(folder, link!), 'utf8')
      expect(record).toMatch(/^# Release window$/mu)
      expect(record).toContain('Check the release decision on Thursday')
    } finally { await rm(home, { recursive: true, force: true }) }
  })

  it('routes a private conversation watch to an offline guide with a usable Main rule', async () => {
    expect(agentMuxBaseSkill()).toMatch(/\| mote \| .*watch .*amux mote --skill/u)
    for (const module of ['mote', 'context', 'automation'])
      expect(agentMuxModuleSkill(module), module).toContain('amux mote playbook watch')
    const read = await run(['--endpoint', endpoint, 'mote', 'playbook', 'watch'])
    expect(read.code, read.stderr).toBe(0)
    const output = JSON.parse(read.stdout)
    expect(output).toMatchObject({ ok: true, operation: 'mote.playbook.watch', result: { readOnly: true, format: 'markdown' } })
    expect(connections).toBe(0)
    expect((await readdir(root, { recursive: true })).sort()).toEqual(originalFiles)

    const manual = output.result.document as string
    for (const command of ['context ls', 'automation hooks', 'automation hook', 'context events', 'context read'])
      expect(manual).toContain('amux ' + command + ' ')
    for (const field of ['delegatedObservation', 'managedByMain', 'enabled:false']) expect(manual).toContain(field)
    const example = /~~~json\n([\s\S]+?)\n~~~/u.exec(manual)
    expect(example).not.toBeNull()
    const rule = JSON.parse(example![1]!)
    expect(rule).toMatchObject({ event: 'group', destination: { kind: 'mote' }, revision: 0 })
    expect(rule.prompt).not.toContain('subscriptionId')

    // Exercise the published example and its two receipt reads against the private recorder.
    const probe = new ObjectCliProbe()
    await probe.start()
    try {
      const target = { spaceId: 'mote', zoneId: 'home', expectedResource: { hostId: 'local', workspaceId: 'original', workspacePath: probe.root } }
      const params = { target, subscriptionId: 'original-room', enabled: true, rule }
      const receipt = { target, receiptId: 17 }
      const hit = { ...receipt, sequence: 42 }
      const submit = async (args: string[], input: unknown) => {
        const result = await probe.run(['--endpoint', 'unix:' + probe.socketPath, ...args], JSON.stringify(input))
        expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'CLI_ROUTE_PROBE' } })
      }
      await submit(['automation', 'hook', '--input', '-'], params)
      for (const match of manual.matchAll(/`amux (automation hits? --input -)`/gu)) {
        const args = match[1]!.split(' ')
        await submit(args, args[1] === 'hits' ? receipt : hit)
      }
      expect(probe.requests).toMatchObject([
        { method: 'automation.hook', params },
        { method: 'automation.hits', params: receipt },
        { method: 'automation.hit', params: hit }
      ])
    } finally { await probe.stop() }
  }, 30000)

  it('actual compiled Mote skill and PMO manual retain cooperation, memory and delivery duties offline', async () => {
    const dead = `unix:${join(root, 'never-started.sock')}`
    // The live trap proves zero connections; the dead address also proves no reachable owner is needed.
    for (const selectedEndpoint of [endpoint, dead]) {
      const mote = await run(['--endpoint', selectedEndpoint, 'mote', '--skill'])
      expect(mote.code, mote.stderr).toBe(0); expect(mote.stderr).toBe('')
      for (const duty of [
        'before asking for a persona', getAmuxProtocolTemplate('knowledge-consolidation', 'maintain'),
        'Use the original revision', 'Check the saved version in the receipt or read back manual edits', 'source-only withdrawal marker',
        'existing discussions keep their earlier context', 'authorized secure storage path',
        'do not persist the secret', 'amux mote playbook pmo', 'amux goal --skill',
        'Keep MEMORY.md a short current index', 'reusable results in outcome/',
        'Fix the current task first', 'amux knowledge playbook consolidate',
        getAmuxProtocolTemplate('knowledge-consolidation', 'lookup'), 'amux --help file read',
        'narrow, correct or withdraw that same method', 'record a confirmed preference for its actual author even when no method changed',
        'global installed skills or permissions', 'amux notebook --skill',
        'create an ordinary Markdown note through Files', 'label a proposal',
        'amux schedule --skill', 'amux schedule create --help',
        'one finite reminder for your exact Session with a clear purpose and deadline', 'A reminder delivered is not work completed'
      ]) expect(mote.stdout, duty).toContain(duty)

      const pmo = await run(['--endpoint', selectedEndpoint, 'mote', 'playbook', 'pmo'])
      expect(pmo.code, pmo.stderr).toBe(0); expect(pmo.stderr).toBe('')
      const result = JSON.parse(pmo.stdout)
      expect(result).toMatchObject({ ok: true, operation: 'mote.playbook.pmo', result: { readOnly: true, format: 'markdown' } })
      const manual = result.result.document as string
      for (const duty of [
        'Keep that original ID', 'Registration does not\ncreate a directory or instructions',
        'initial-instruction path', 'bind the actual Executor and Session',
        'Implement personally only when the user explicitly asks',
        'collect\nthe original delegated reports', 'Follow `amux name --skill`',
        'do not complete\nthe business Goal', 'amux goal --skill'
      ]) expect(manual, duty).toContain(duty)
      expect(manual).toContain(goalRoleGuidance({ role: 'manager' }))
      expect(manual).not.toContain('## Executor responsibilities')
      const naming = await run(['--endpoint', selectedEndpoint, 'name', '--skill'])
      expect(naming.code, naming.stderr).toBe(0)
      expect(naming.stdout).toContain('protects `manual` names, manual `clear`, `launch` names and `retained`')
    }
    expect(connections).toBe(0)
    expect((await readdir(root, { recursive: true })).sort()).toEqual(originalFiles)
  })

  it('actual offline schedule skill explains accurate once-only countdowns through the original commands', async () => {
    const result = await run(['--endpoint', endpoint, 'schedule', '--skill'])
    expect(result.code, result.stderr).toBe(0)
    for (const duty of [
      'schedule create --data <FILE|->', 'afterMs:', '90000 for 90 seconds',
      'It cannot enable checkIn', 'fixes nextCheckAt as its absolute deadline',
      'keeps that deadline', 'Pause suspends delivery, not time',
      'One confirmed input delivery ends a countdown', 'The original Host owns scheduling independently of Desktop windows',
      'the target Runtime must remain available', 'sleep or offline delivery is not promised',
      'Desktop does not transfer that responsibility to a window or confirm delivery',
      'Inspect original schedule facts after an unknown result', 'Repeating the same operationId'
    ]) expect(result.stdout, duty).toContain(duty)
    expect(connections).toBe(0)
    expect((await readdir(root, { recursive: true })).sort()).toEqual(originalFiles)
  })

  it('actual compiled Topic skill explains existing structure and confirmed knowledge maintenance offline', async () => {
    const dead = `unix:${join(root, 'never-started.sock')}`
    for (const selectedEndpoint of [endpoint, dead]) {
      const topic = await run(['--endpoint', selectedEndpoint, 'topic', '--skill'])
      expect(topic.code, topic.stderr).toBe(0); expect(topic.stderr).toBe('')
      // Assert useful duties in the actual CLI output rather than equality with its source constant.
      for (const duty of [
        'topic.md: short current purpose', 'refs/: original source material and evidence',
        'outcome/: reusable findings and deliverables', '.agents/: concise collaborator identity and handoff',
        'Wiki: selected startup instructions and context', 'do not require a new taxonomy or moving old',
        'confirmed decision, important correction, reusable result or open commitment',
        'relevant original knowledge as needed', getAmuxProtocolTemplate('knowledge-consolidation', 'maintain'),
        'update the authorized method and its short index once', 'mark superseded conclusions clearly',
        'No extra note is needed when nothing', 'save with its revision/CAS and read back before',
        'needed update that was not saved or confirmed', 'after an unknown result instead of blindly writing again',
        'delivery to a new Session and actual model use remain separate facts'
      ]) expect(topic.stdout, duty).toContain(duty)
      expect(topic.stdout).toContain('topic knowledge ls/search/read/write')
      expect(topic.stdout).toContain('amux file --skill')
      expect(topic.stdout).not.toContain('## Remember at useful moments')
    }
    expect(connections).toBe(0)
    expect((await readdir(root, { recursive: true })).sort()).toEqual(originalFiles)
  })

  it('gives Topic and Mote one shared rule for updating the working summary', () => {
    const rule = getAmuxProtocolTemplate('knowledge-consolidation', 'maintain')
    expect(rule).toContain('dated source link')
    expect(rule).toContain('effective date')
    expect(rule).toContain('Update topic.md only for a changed goal, next action, decision or evidence path')
    expect(rule).toContain('Replace closed items with outcomes or links')
    expect(rule).toContain('Link recurring logs once')
    for (const name of ['topic', 'mote'] as const)
      expect(agentMuxModuleSkill(name)!.split(rule), name).toHaveLength(2)
  })

  it('PMO operational references use the actual registered command syntax', () => {
    const manual = agentMuxPlaybook('actions/mote-pmo').document
    // Preserve wrapped selectors and shared options as well as alternative modes.
    const lines = manual.split('\n\n').filter(block => block.startsWith('amux '))
      .flatMap(block => block.split(/\n(?=amux )/u))
    expect(lines.length).toBeGreaterThan(0)
    expect(lines.length).toBe(manual.match(/^amux /gmu)?.length)
    const referenced = new Set<string>()
    for (const line of lines) {
      const command = AGENTMUX_CLI_COMMANDS.find(item => {
        const prefix = 'amux ' + item.method.replaceAll('.', ' ')
        return line === prefix || line.startsWith(prefix + ' ')
      })
      expect(command, line).toBeDefined()
      expect(line).toBe(`amux ${command!.method.replaceAll('.', ' ')}${command!.usage ? ' ' + command!.usage : ''}`)
      referenced.add(command!.method)
    }
    for (const method of ['goal.create', 'goal.inspect', 'goal.update', 'settings.workspaces.register',
      'agent.open', 'goal.delegate', 'goal.report', 'goal.collect', 'agent.rename', 'space.rename'])
      expect(referenced.has(method), method).toBe(true)
  })

  it('rejects only invalid local module reads and preserves literal --skill command data', async () => {
    for (const module of ['not-registered', '__proto__', 'constructor', 'goal.inspect', 'Goal']) {
      expect(agentMuxModuleSkill(module)).toBeNull()
      const result = await run(['--endpoint', endpoint, module, '--skill'])
      expect(result.code, module).toBe(1)
      expect(result.stdout).toBe('')
      expect(JSON.parse(result.stderr)).toMatchObject({ ok: false, error: {
        code: 'INVALID_CLI_ARGUMENT', message: 'Unknown module. Run amux --skill for the local module directory.'
      } })
    }
    const message = await parseAgentMuxCliInvocation(['agent', 'send', '--to-session', 'SID', '--text', '--skill'])
    expect(message.command.method).toBe('agent.send')
    expect(message.params).toMatchObject({ target: { kind: 'agent-session', agentSessionId: 'SID' }, text: '--skill' })
    const file = await parseAgentMuxCliInvocation(['file', 'open', '--path', '--skill', '--zone', 'ZONE'])
    expect(file.command.method).toBe('file.open')
    expect(file.params.path).toBe('--skill')
    expect(connections).toBe(0)
    expect((await readdir(root, { recursive: true })).sort()).toEqual(originalFiles)
  })

  it('shares Goal role guidance with the default handbook and preserves exact source context', () => {
    const context = { role: 'manager' as const, goalId: 'G /\n--goal other', agentSessionId: 'SID-original',
      runId: 'RUN-original', source: { kind: 'patrol', operationId: 'OP-original', messageId: 'M-original', threadId: 'T-original' } }
    const guidance = goalRoleGuidance(context)
    const line = guidance.split('\n').find(value => value.startsWith('Known original context: '))!
    expect(JSON.parse(line.slice('Known original context: '.length))).toEqual({ goalId: context.goalId,
      agentSessionId: context.agentSessionId, runId: context.runId, source: context.source })
    expect(guidance.split('amux goal --skill')).toHaveLength(2)
    expect(agentMuxPlaybook('actions/mote-pmo').document).toContain(goalRoleGuidance({ role: 'manager' }))
    expect(goalRoleGuidance({ role: 'executor' })).toContain('Report each criterion as met, gap or unknown with evidence')
    expect(guidance).toContain('inspect the frozen scope')
    expect(guidance).toContain('do not establish acceptance')
  })

  it('actual compiled CLI keeps literal --skill input on the original command route', async () => {
    // Only the Unix transport receipt is controlled; no business owner applies these writes.
    const probe = new ObjectCliProbe()
    await probe.start()
    try {
      const message = await probe.run(['--endpoint', `unix:${probe.socketPath}`, 'agent', 'send',
        '--to-session', 'SID', '--text', '--skill', '--operation-id', 'original-literal-message'])
      expect(message.code, message.stderr).toBe(1)
      expect(JSON.parse(message.stderr)).toMatchObject({ operation: 'agent.send', error: { code: 'CLI_ROUTE_PROBE' } })
      const file = await probe.run(['--endpoint', `unix:${probe.socketPath}`, 'file', 'open', '--path', '--skill',
        '--zone', 'ZONE', '--operation-id', 'original-literal-file'])
      expect(file.code, file.stderr).toBe(1)
      expect(JSON.parse(file.stderr)).toMatchObject({ operation: 'file.open', error: { code: 'CLI_ROUTE_PROBE' } })
      expect(probe.requests).toHaveLength(2)
      expect(probe.requests[0]).toMatchObject({ method: 'agent.send', params: {
        target: { kind: 'agent-session', agentSessionId: 'SID' }, text: '--skill', operationId: 'original-literal-message'
      } })
      expect(probe.requests[1]).toMatchObject({ method: 'file.open', params: { path: '--skill', operationId: 'original-literal-file' } })
    } finally { await probe.stop() }
  })
})
