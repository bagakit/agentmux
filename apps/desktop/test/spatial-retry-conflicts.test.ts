import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { createWorkspaceLayout } from '@agentmux/layout'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { DesktopSpatialPersistence, desktopSpatialGraph, desktopWorkbenchFromSpatial, SpatialConflictError } from '../src/renderer/src/lib/desktop-spatial-state'

function workbench(a: string, b: string, c: string) {
  const tabs = Object.entries({ a, b, c }).map(([id, title]) => [id, {
    ...createWorkbenchTab(id, { regionId: id + '-region', kind: 'file', workspaceId: 'project', path: id + '.md' }),
    title
  }] as const)
  return desktopSpatialGraph({ config: null, sessions: [], tabs: Object.fromEntries(tabs),
    layouts: { project: createWorkspaceLayout('group', ['a', 'b', 'c']) }, spaceZoneBindings: {}, spatialRequests: {} }, [])
}

for (const failure of ['before', 'after'] as const) {
  it.each([
    { edit: 'unchanged', nextB: null, expected: ['resources:tab:a', 'resources:tab:b'] },
    { edit: 'accept A', nextB: 'Local B', expected: ['resources:tab:b'] },
    { edit: 'accept A and edit B again', nextB: 'Edited B', expected: ['resources:tab:b'] },
    { edit: 'accept both', nextB: 'Remote B', expected: [] },
    { edit: 'both writers choose X offline', nextB: 'X', converge: true, expected: [] },
    { edit: 'both choose X without a prior conflict', nextB: 'X', converge: true, untouched: true, expected: [] },
    { edit: 'first conflict during retry, accept both', nextB: null, late: true, duringRetry: 'Remote B', expected: [] },
    { edit: 'first conflict during retry, edit again', nextB: null, late: true, duringRetry: 'Edited B', followup: 'edit', expected: ['resources:tab:b'] },
    { edit: 'accept B while retrying', nextB: 'Edited B', duringRetry: 'Remote B', expected: [] },
    { edit: 'edit C while retrying', nextB: 'Edited B', duringRetry: 'Edited B', expected: ['resources:tab:b'] },
    { edit: 'accept B while saving C', nextB: 'Edited B', duringRetry: 'Edited B', followup: 'accept', expected: [] },
    { edit: 'edit C twice while retrying', nextB: 'Edited B', duringRetry: 'Edited B', followup: 'edit', expected: ['resources:tab:b'] },
    { edit: 'edit B while saving C', nextB: 'Edited B', duringRetry: 'Edited B', followup: 'retitle', expected: ['resources:tab:b'] },
    { edit: 'accept B and continue editing C', nextB: 'Edited B', duringRetry: 'Remote B', followup: 'edit', expected: [] },
    { edit: 'disconnect again while saving C', nextB: 'Edited B', duringRetry: 'Edited B', followup: 'disconnect', expected: ['resources:tab:b'] }
  ])(`reports unresolved keys once after disconnecting ${failure} writing ($edit)`, async ({
    nextB, converge, untouched, late, duringRetry, followup, expected
  }) => {
    const directory = await mkdtemp(join(tmpdir(), 'amux-spatial-retry-'))
    const owner = new AgentMuxSpatialStateStore(join(directory, 'state.json'))
    const notices: string[][] = [], attempts: number[] = [], notificationsAtWrite: number[] = []
    const finalC = followup && followup !== 'accept' ? 'Independent3' : duringRetry ? 'Independent2' : 'Independent'
    let reads = 0, disconnected = false, fail = true
    const client: DesktopSpatialPersistence = new DesktopSpatialPersistence({
      read: () => {
        reads++
        return disconnected ? Promise.reject(new Error('Offline')) : owner.read()
      },
      onChange: listener => owner.subscribe(listener),
      commit: async input => {
        attempts.push(input.expectedRevision)
        notificationsAtWrite.push(notices.length)
        if (duringRetry && attempts.length === 4) client.stage(workbench('Remote A', duringRetry, 'Independent2'))
        if (followup && duringRetry && attempts.length === 5) {
          const title = followup === 'retitle' ? 'Edited again' : followup === 'accept' ? 'Remote B' : duringRetry
          client.stage(workbench('Remote A', title, finalC))
          if (followup === 'disconnect') fail = true
        }
        if (input.expectedRevision === 1 || !fail) return owner.commit(input)
        if (failure === 'after') await owner.commit(input)
        disconnected = true
        throw new Error('Lost storage reply')
      }
    }, error => {
      if (error instanceof SpatialConflictError) notices.push(error.conflicts.map(conflict => conflict.key))
    })
    try {
      await owner.commit({ expectedRevision: 0, graph: workbench('A', 'B', 'C') })
      await client.read()
      await owner.commit({ expectedRevision: 1, graph: late ? workbench('A', 'B', 'C') : workbench('Remote A', 'Remote B', 'C') })
      client.stage(untouched ? workbench('A', 'B', 'Independent') : workbench('Local A', 'Local B', 'Independent'))
      await expect(client.flush()).rejects.toThrow('Lost storage reply')
      expect((await owner.read())!.revision).toBe(failure === 'after' ? 3 : 2)
      expect(notices).toEqual([])
      expect(client.pendingChanges).toBe(true)

      // A second outage must not erase a conflict from the first rebased attempt.
      disconnected = false
      await expect(client.flush()).rejects.toThrow('Lost storage reply')
      if (converge || late) {
        const saved = (await owner.read())!
        const graph = workbench('Remote A', converge ? 'X' : 'Remote B', failure === 'after' ? 'Independent' : 'C')
        await owner.commit({ expectedRevision: saved.revision, graph })
      }
      disconnected = false
      fail = false
      if (nextB) client.stage(workbench('Remote A', nextB, 'Independent'))
      if (followup === 'disconnect') {
        await expect(client.flush()).rejects.toThrow('Lost storage reply')
        expect(notices).toEqual([])
        disconnected = false
        fail = false
      }
      await client.flush()
      const cold = await new AgentMuxSpatialStateStore(owner.path).read()
      expect(desktopWorkbenchFromSpatial(cold!.graph).tabs).toMatchObject({
        a: { title: 'Remote A' }, b: { title: converge ? 'X' : 'Remote B' }, c: { title: finalC }
      })
      expect(notices).toEqual(expected.length ? [expected] : [])
      expect(client.conflicts.map(conflict => conflict.key)).toEqual(expected)
      expect(client.saveObservation.conflicts).toBe(expected.length)
      expect(client.pendingChanges).toBe(false)
      expect(notificationsAtWrite.every(count => count === 0)).toBe(true)
      const retryRevision = (failure === 'after' ? 4 : 2) + (converge || late ? 1 : 0)
      const revisions = [1, 2, failure === 'after' ? 3 : 2, retryRevision]
      if (duringRetry) revisions.push(retryRevision + 1)
      if (followup && followup !== 'accept') revisions.push(retryRevision + (followup === 'disconnect' && failure === 'before' ? 1 : 2))
      expect(attempts).toEqual(revisions)
      expect(reads).toBe(followup === 'disconnect' ? 8 : 6)
    } finally {
      client.dispose()
      await rm(directory, { recursive: true, force: true })
    }
  })
}
