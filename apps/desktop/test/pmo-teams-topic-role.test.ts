import { mkdir, mkdtemp, rm, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import type { WorkspaceRecord } from '../src/shared/contracts.js'
import { ScratchTopics } from '../src/main/scratch-topics.js'
import { DEFAULT_PMO_TEAMS_TOPIC_WIKI, DEFAULT_TOPIC_WIKI, MOTE_COORDINATION_ROLE, SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

async function workspace(): Promise<WorkspaceRecord> {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'agentmux-leader-role-')))
  roots.push(parent)
  const path = join(parent, 'scratch'); await mkdir(path)
  return { id: SCRATCH_WORKSPACE_ID, name: 'Scratch', hostId: 'local', path, kind: 'folder' }
}

describe('PMO teams topic role contract', () => {
  it('injects exact main-Agent discovery and the human confirmation boundary for the main Mote', async () => {
    const topics = new ScratchTopics()
    const prepared = await topics.prepareAgent(await workspace(), 'launcher:leader', { providerId: 'codex', sessionId: 'leader-1' })

    expect(prepared.snapshot.wiki?.content).toBe(DEFAULT_PMO_TEAMS_TOPIC_WIKI)
    expect(prepared.prompt).toContain(MOTE_COORDINATION_ROLE)
    expect(prepared.prompt).toMatch(/whoami.*exact workface.*saved Main binding in MOTE\.md/u)
    expect(prepared.prompt).toContain('Members report through their original assignments')
    expect(prepared.prompt).toContain('mote --skill')
    expect(prepared.prompt).not.toContain('mote playbook pmo')
    expect(prepared.prompt).not.toContain('goal --skill')
    expect(prepared.prompt).toContain('Never confirm or accept for the user')
  })

  it('injects the same role discovery for a fresh custom Mote without appointing every member', async () => {
    const topics = new ScratchTopics()
    const project = await workspace()
    await topics.ensureMote(project, 'launcher:fresh-ideas')
    const prepared = await topics.prepareAgent(project, 'launcher:fresh-ideas', { providerId: 'codex', sessionId: 'fresh-1' })

    expect(prepared.snapshot.soul).toBeDefined()
    expect(prepared.snapshot.wiki?.content).toBe(DEFAULT_TOPIC_WIKI)
    expect(prepared.prompt).toContain(MOTE_COORDINATION_ROLE)
    expect(prepared.prompt).toContain('mote --skill')
    expect(prepared.prompt).toContain('An unknown binding or shared identity grants no role')
    expect(prepared.prompt).toContain('proactively reuse a suitable member')
    expect(prepared.prompt).toContain('Check uncertain receipts before retrying')
    // The methods live in the local playbook, rather than every fresh discussion.
    expect(prepared.prompt).not.toContain('agent rename --derived')
    expect(prepared.prompt).not.toContain('initial-instruction path')
  })

  it('keeps ordinary Topics on the generic role and Wiki', async () => {
    const topics = new ScratchTopics()
    const prepared = await topics.prepareAgent(await workspace(), 'view:ordinary', { providerId: 'codex', sessionId: 'ordinary-1' })

    expect(prepared.snapshot.wiki?.content).toBe(DEFAULT_TOPIC_WIKI)
    expect(prepared.prompt).not.toContain(MOTE_COORDINATION_ROLE)
    expect(prepared.prompt).not.toContain('Do not create an empty Goal before the proposed requirement is understood and confirmed')
  })
})
