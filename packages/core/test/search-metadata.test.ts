import { describe, expect, it } from 'vitest'
import { searchAgentMuxMetadata, type AgentMuxSearchMetadata } from '../src/search-metadata.js'
import { formatAmuxObjectLink } from '../src/sharing.js'

const facts = (): AgentMuxSearchMetadata => ({
  sessions: [
    { agentSessionId: 'CaseAgent', hostId: 'host-a', kind: 'agent', workspaceId: 'resource-workspace', identities: ['RetainedRun', 'NativeConversation'], text: ['A readable task', 'feature/blue'] },
    { agentSessionId: 'CaseAgent', hostId: 'host-b', kind: 'agent', identities: ['OtherNative'], text: ['Other host'] },
    { agentSessionId: 'PlainTerminal', hostId: 'host-a', kind: 'terminal', identities: ['TerminalRun'], text: ['Shell output'] }
  ], sources: [], projects: [{ hostId: 'host-a', projectId: 'real-project', name: 'Original project', sessionIds: ['CaseAgent'] }],
  catalog: {
    spaces: [{ spaceId: 'FolderSpace', kind: 'folder', name: 'Folder', hostId: 'host-a', directoryPath: 'workspace-root', projectId: 'real-project' }],
    zones: [
      { zoneId: 'OriginalZone', workspaceId: 'resource-workspace', kind: 'directory', hostId: 'host-a', directoryPath: 'workspace-root', branch: 'feature/blue' },
      { zoneId: 'AdjacentZone', workspaceId: 'resource-workspace', kind: 'directory', hostId: 'host-a', directoryPath: 'workspace-root', branch: null }
    ], bindings: [{ zoneId: 'OriginalZone', spaceId: 'FolderSpace' }],
    tabs: [{ tabId: 'OriginalTab', zoneId: 'OriginalZone', workspaceId: 'resource-workspace', name: 'Work', regionIds: ['OriginalRegion'] }],
    regions: [{ regionId: 'OriginalRegion', tabId: 'OriginalTab', kind: 'agent', agentSessionId: 'CaseAgent', runId: 'CurrentRun', execution: { hostId: 'host-a', cwd: 'workspace-root' } }],
    locations: ['GroupOne', 'GroupTwo'].map(groupId => ({ spaceId: 'FolderSpace', zoneId: 'OriginalZone', workspaceId: 'resource-workspace', displayWorkspaceId: 'display-workspace', groupId, tabId: 'OriginalTab', regionId: 'OriginalRegion' }))
  }
})

describe('Core original-object metadata search', () => {
  it('keeps published Host aliases out of unqualified local metadata identity matching', () => {
    const input = facts(), before = structuredClone(input)
    for (const query of ['amux://host/studio', 'amux://host/studio/agent/CaseAgent?runtime=original']) {
      const result = searchAgentMuxMetadata(query, input)
      expect(result.issue).toContain('node locate')
      expect(result.sessions).toEqual([]); expect(result.locations).toEqual([])
    }
    expect(input).toEqual(before)
  })
  it('matches Mote links by exact durable Space and never treats a plain Space or uninspected event as that Mote', () => {
    const input = facts()
    expect(searchAgentMuxMetadata('amux://mote/FolderSpace', input).sessions).toEqual([])
    input.catalog.spaces.push({ spaceId: 'Unplaced', kind: 'container', name: 'Unrelated container', hostId: 'host-a', directoryPath: 'container-root', projectId: null })
    expect(searchAgentMuxMetadata('amux://mote/Unplaced', input).unplaced).toEqual([])
    input.catalog.spaces[0] = { ...input.catalog.spaces[0]!, kind: 'mote', topicId: 'launcher:leader' }
    const linked = searchAgentMuxMetadata('amux://mote/FolderSpace', input)
    expect(linked.sessions).toEqual([{ hostId: 'host-a', agentSessionId: 'CaseAgent', kind: 'agent' }])
    expect(linked.locations.map(location => location.reference.groupId)).toEqual(['GroupOne', 'GroupTwo'])
    const event = searchAgentMuxMetadata('amux://mote/FolderSpace/thread/original-event', input)
    expect(event.issue).toContain('original Mote thread')
    expect(event.sessions).toEqual([])
    expect(event.locations).toEqual([])
  })

  it('separates literal identity matching, text and typed Agent links from Terminal identity', () => {
    const input = facts(), before = structuredClone(input)
    for (const query of ['RetainedRun', 'NativeConversation', 'READABLE TASK', 'feature/blue', 'real-project']) {
      expect(searchAgentMuxMetadata(query, input).sessions).toEqual([{ hostId: 'host-a', agentSessionId: 'CaseAgent', kind: 'agent' }])
    }
    expect(searchAgentMuxMetadata('nativeconversation', input).sessions).toEqual([])
    expect(searchAgentMuxMetadata('PlainTerminal', input).sessions).toEqual([{ hostId: 'host-a', agentSessionId: 'PlainTerminal', kind: 'terminal' }])
    expect(searchAgentMuxMetadata(formatAmuxObjectLink({ kind: 'agent', agentSessionId: 'PlainTerminal' }), input).sessions).toEqual([])
    expect(searchAgentMuxMetadata('amux://agent/', input).issue).toBeTruthy()
    expect(input).toEqual(before)
  })

  it('keeps exact Host and original Zone membership and every display occurrence', () => {
    const input = facts()
    expect(searchAgentMuxMetadata(formatAmuxObjectLink({ kind: 'region', regionId: 'OriginalRegion' }), input).sessions).toEqual([{ hostId: 'host-a', agentSessionId: 'CaseAgent', kind: 'agent' }])
    expect(searchAgentMuxMetadata(formatAmuxObjectLink({ kind: 'zone', zoneId: 'AdjacentZone' }), input).sessions).toEqual([])
    const result = searchAgentMuxMetadata(formatAmuxObjectLink({ kind: 'tab', tabId: 'OriginalTab' }), input)
    expect(result.locations.map(location => location.reference.groupId)).toEqual(['GroupOne', 'GroupTwo'])
    expect(searchAgentMuxMetadata('GroupTwo', input).locations.map(location => location.reference.groupId)).toEqual(['GroupTwo'])
    expect(searchAgentMuxMetadata('workspace-root', input).unplaced).toContainEqual({ kind: 'zone', id: 'AdjacentZone', name: 'workspace-root' })
    expect(searchAgentMuxMetadata('OtherNative', input).sessions).toEqual([{ hostId: 'host-b', agentSessionId: 'CaseAgent', kind: 'agent' }])
  })

  it('does not collapse link types when original object IDs happen to be equal', () => {
    const input = facts()
    input.catalog.spaces.push({ spaceId: 'CaseAgent', kind: 'container', name: 'Same scalar identity', hostId: 'host-a', directoryPath: 'container-root', projectId: null })
    const result = searchAgentMuxMetadata(formatAmuxObjectLink({ kind: 'space', spaceId: 'CaseAgent' }), input)
    expect(result.sessions).toEqual([])
    expect(result.unplaced).toEqual([{ kind: 'space', id: 'CaseAgent', name: 'Same scalar identity' }])
    Object.defineProperty(input, 'catalog', { get() { throw Error('Empty query must not traverse unrelated spatial facts') } })
    expect(searchAgentMuxMetadata('', input).sessions).toHaveLength(3)
  })

  it('keeps unknown execution positions searchable without assigning their identities to a lone Session candidate', () => {
    const input = facts()
    input.sessions = input.sessions.filter(session => session.hostId === 'host-a')
    input.catalog.regions[0]!.execution = null
    const query = formatAmuxObjectLink({ kind: 'region', regionId: 'OriginalRegion' })
    const result = searchAgentMuxMetadata(query, input)
    expect(result.locations.map(location => location.reference.groupId)).toEqual(['GroupOne', 'GroupTwo'])
    expect(result.sessions).toEqual([])
    expect(searchAgentMuxMetadata('CaseAgent', input).sessions).toEqual([{ hostId: 'host-a', agentSessionId: 'CaseAgent', kind: 'agent' }])
    input.catalog.regions[0]!.execution = { hostId: 'host-b', cwd: 'original-resource' }
    expect(searchAgentMuxMetadata(query, input).sessions).toEqual([])
    input.catalog.regions[0]!.execution = { hostId: 'host-a', cwd: 'original-resource' }
    expect(searchAgentMuxMetadata(query, input).sessions).toEqual([{ hostId: 'host-a', agentSessionId: 'CaseAgent', kind: 'agent' }])
  })

  it('ranks metadata deterministically across four relevance tiers, exposes match cues, and drops kind/opaque-ID substring noise', () => {
    const opaqueSpaceId = JSON.stringify(['local', '/topics/mote-home'])
    const opaqueZoneId = JSON.stringify([opaqueSpaceId, 'home'])
    const input: AgentMuxSearchMetadata = {
      sessions: [
        { agentSessionId: 'ctx-only', hostId: 'host-a', kind: 'agent', title: 'Daily standup', text: ['Idle'], context: [{ label: 'Mote: Mote Hub', value: 'Mote Hub' }], identities: [] },
        { agentSessionId: 'MoteExactId', hostId: 'host-a', kind: 'agent', title: 'Unrelated title', text: ['Working'], identities: ['MoteExactId'] },
        { agentSessionId: 'activity-hit', hostId: 'host-a', kind: 'agent', title: 'Sync workflow', text: ['Reviewing Mote schedule'], identities: [] },
        { agentSessionId: 'sub-title', hostId: 'host-a', kind: 'agent', title: 'Alpha Mote reviewer', text: ['Idle'], identities: [] },
        { agentSessionId: 'prefix-title', hostId: 'host-a', kind: 'agent', title: 'Mote coordinator', text: ['Idle'], identities: [] },
        { agentSessionId: 'exact-title', hostId: 'host-a', kind: 'agent', title: 'Mote', text: ['Idle'], identities: [] }
      ],
      sources: [],
      projects: [],
      catalog: {
        spaces: [{ spaceId: opaqueSpaceId, kind: 'mote', name: 'Mote Space', hostId: 'host-a', directoryPath: '/topics/mote-home', projectId: null, topicId: 'launcher:pmo' }],
        zones: [{ zoneId: opaqueZoneId, workspaceId: '__scratch__', kind: 'home', hostId: 'host-a', directoryPath: '/topics/mote-home', branch: null }],
        bindings: [{ zoneId: opaqueZoneId, spaceId: opaqueSpaceId }],
        tabs: [
          { tabId: 'tab-1', zoneId: opaqueZoneId, workspaceId: '__scratch__', name: 'Dashboard', regionIds: ['reg-1'] },
          { tabId: 'tab-2', zoneId: opaqueZoneId, workspaceId: '__scratch__', name: null, regionIds: ['reg-2'] },
          { tabId: 'tab-3', zoneId: opaqueZoneId, workspaceId: '__scratch__', name: null, regionIds: ['reg-3'] }
        ],
        regions: [
          { regionId: 'reg-1', tabId: 'tab-1', kind: 'browser', agentSessionId: null, runId: null, execution: null, browserId: 'br-1' },
          { regionId: 'reg-2', tabId: 'tab-2', kind: 'file', agentSessionId: null, runId: null, execution: null, file: { workspaceId: '__scratch__', path: 'topic--launcher--pmo/MoteNotes.md', zoneRelativePath: 'MoteNotes.md' } },
          { regionId: 'reg-3', tabId: 'tab-3', kind: 'agent', agentSessionId: 'exact-title', runId: 'run-1', execution: { hostId: 'host-a', cwd: '/topics/mote-home' } }
        ],
        locations: [
          { spaceId: opaqueSpaceId, zoneId: opaqueZoneId, workspaceId: '__scratch__', displayWorkspaceId: '__scratch__', groupId: 'g1', tabId: 'tab-1', regionId: 'reg-1' },
          { spaceId: opaqueSpaceId, zoneId: opaqueZoneId, workspaceId: '__scratch__', displayWorkspaceId: '__scratch__', groupId: 'g1', tabId: 'tab-2', regionId: 'reg-2' },
          { spaceId: opaqueSpaceId, zoneId: opaqueZoneId, workspaceId: '__scratch__', displayWorkspaceId: '__scratch__', groupId: 'g1', tabId: 'tab-3', regionId: 'reg-3' }
        ]
      }
    }
    const ranked = searchAgentMuxMetadata('Mote', input)
    expect(ranked.sessions.map(s => s.agentSessionId)).toEqual(['exact-title', 'prefix-title', 'sub-title', 'activity-hit', 'MoteExactId', 'ctx-only'])
    expect(ranked.sessionMatches[JSON.stringify(['host-a', 'agent', 'exact-title'])]).toEqual({ tier: 1, field: 'title' })
    expect(ranked.sessionMatches[JSON.stringify(['host-a', 'agent', 'activity-hit'])]).toEqual({ tier: 2, field: 'activity', label: 'Activity' })
    expect(ranked.sessionMatches[JSON.stringify(['host-a', 'agent', 'MoteExactId'])]).toEqual({ tier: 3, field: 'identity', label: 'ID' })
    expect(ranked.sessionMatches[JSON.stringify(['host-a', 'agent', 'ctx-only'])]).toEqual({ tier: 4, field: 'context', label: 'Mote: Mote Hub' })

    // Exact title Agent ('Mote') -> prefix file ('MoteNotes.md') -> context-only browser ('Dashboard' inside Mote Space)
    expect(ranked.locations.map(l => l.reference.regionId)).toEqual(['reg-3', 'reg-2', 'reg-1'])
    expect(ranked.locations[0]!.match).toEqual({ tier: 1, field: 'title' })
    expect(ranked.locations[1]!.match).toEqual({ tier: 1, field: 'title' })
    expect(ranked.locations[2]!.match).toEqual({ tier: 4, field: 'context', label: 'Mote: Mote Space' })

    // Plain-text queries must not match raw region.kind or substrings inside JSON opaque space/zone IDs
    expect(searchAgentMuxMetadata('browser', input).locations).toEqual([])
    expect(searchAgentMuxMetadata('file', input).locations).toEqual([])
    expect(searchAgentMuxMetadata('local', input).locations).toEqual([])
    // Exact full opaque Space/Zone IDs and typed amux:// links still match cleanly
    expect(searchAgentMuxMetadata(opaqueSpaceId, input).locations).toHaveLength(3)
    expect(searchAgentMuxMetadata(formatAmuxObjectLink({ kind: 'mote', spaceId: opaqueSpaceId }), input).locations).toHaveLength(3)
  })
})
