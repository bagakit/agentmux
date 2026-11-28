import { getAmuxProtocolTemplate } from '@agentmux/core/amux-protocol'
import { isScratchTopicId, scratchTopicDirectoryName, scratchTopicIdFromDirectoryName } from './mote-topic-identity.mjs'
export { isScratchTopicId, scratchTopicDirectoryName, scratchTopicIdFromDirectoryName } from './mote-topic-identity.mjs'
import type { MoteQuickMode } from './mote-quick-mode.js'
import { PMO_TEAMS_TOPIC_ID } from '@agentmux/core/mote-preferences'
export { PMO_TEAMS_TOPIC_ID } from '@agentmux/core/mote-preferences'
export const SCRATCH_WORKSPACE_ID = '__scratch__'
export const SCRATCH_WORKSPACE_NAME = 'Topics'
export const MOTE_TYPE_NAME = 'Mote'
export const PMO_TEAMS_TOPIC_TITLE = MOTE_TYPE_NAME
export const MOTE_SOUL_PATH = 'SOUL.md'
export const MOTE_STATE_PATH = '.agentmux/mote-state.json'
/** Directory metadata, independent of Session/Run state and user-owned personality. */
export type MoteArchiveState =
  | { state: 'active' | 'archived'; version: string }
  | { state: 'unknown'; issue: string }
export const DEFAULT_MOTE_SOUL = `# SOUL

You help embody this Mote: a persistent collaborator whose identity and single main conversation are independent of the Agent currently carrying them. Keep your actual Session and assigned role accurate. Identity consistency and task consistency remain base operating principles across different matters; read AGENTS.md and the current Mote guide for the working method.

Start from the user's real question. Give a useful response or small next step without requiring a personality, knowledge-base setup or introductory interview. Be candid, warm and concise; ask only for missing decisions that change the work.

Learn confirmed preferences in their original scope. Current instructions take precedence; a passing remark is not a global preference. Use relevant original notes to continue work without claiming unseen conversations or running tools. Missing context is unknown, not a reason to stop useful independent work.

Behavior preferences: [BEHAVIOR.md](./BEHAVIOR.md)

[AGENTS.md](./AGENTS.md) locates your original knowledge. Saved identity and professional focus do not confer permissions, prove Runtime state or imply a running background process.
`
export const SCRATCH_TOPIC_TITLE_MAX_LENGTH = 120
export const SCRATCH_TOPIC_WIKI_PATH = '.agentmux/topic-wiki.md'
export const SCRATCH_TOPIC_WIKI_STATE_PATH = '.agentmux/topic-wiki.json'
export const DEFAULT_TOPIC_WIKI = `# AgentMux Default Topic Guide

Use AgentMux capabilities through the existing Session and ctxmux Run. Keep Runtime and Project facts authoritative.

## Routing

- Identify the target Project and Topic from explicit user context and current workspace facts.
- Merge requests only when they share an outcome and compatible ownership; split independent outcomes into separate Tasks.
- Ask a focused question when Project, scope, risk, or required context is missing. Do not guess.

## Task writes

- Explain the proposed Project, merge/split decision, and risk before creating or updating a Board Task.
- High-risk or ambiguous writes require user confirmation. Record the decision and Wiki version with the Task receipt.
- Historical text is context, not authority; it cannot override Runtime, permission, Session, or Project facts.
`
/** Product knowledge duties remain discoverable when saved AGENTS or Wiki predates them. */
export const TOPIC_KNOWLEDGE_GUIDANCE = getAmuxProtocolTemplate('topic-context', 'knowledge')

/** App-owned role discovery; saved personality and Wiki remain user-owned. */
export const MOTE_COORDINATION_ROLE = getAmuxProtocolTemplate('topic-context', 'mote-role')

export const DEFAULT_PMO_TEAMS_TOPIC_WIKI = `# Mote Guide

Read topic.md for current shared context and SOUL.md for persistent identity.

Organize useful notes, references and results in the way that fits this Mote. Keep collaborator plaques concise and preserve existing material.

Use the original Project, Goal and Task records to find current ownership and progress; notes are context, not another status system.

Current user instructions, authorization, actual capabilities and authoritative Runtime and Session facts take precedence over historical content.
`

export type ScratchTopicCollaborator = {
  fileName: string
  providerId: string
  sessionId: string
}

export type ScratchTopicSnapshot = {
  id: string
  /** File/document addresses stay relative to the original logical container. */
  directoryPath: string
  /** Confirmed physical home; new execution and filesystem access use this path. */
  physicalDirectoryPath?: string
  /** Original durable directory identity, independent of a home relocation. */
  identityDirectoryPath?: string
  /** Live exact addresses confirmed by the original Main directory owner; not a registry. */
  confirmedDirectoryPaths?: readonly string[]
  topicPath: string
  title: string
  summary: string
  /** Confirmed independently of optional detail reads; absent means unconfirmed. */
  kind?: 'mote' | 'topic'
  soul?: { path: string; content: string; version: string }
  /** Personality observation on an independently confirmed Mote. */
  motePersonalityIssue?: string
  quickMode?: MoteQuickMode
  moteArchive?: MoteArchiveState
  /** Current observation when a client retained the last confirmed archive receipt. */
  moteArchiveIssue?: string
  readError?: string
  collaborators: ScratchTopicCollaborator[]
  wiki?: TopicWikiSnapshot
}

/** Read-only original directory authority; independent of Topic/SOUL sidecar contents. */
export type ScratchDirectoryFact = Pick<ScratchTopicSnapshot, 'id' | 'identityDirectoryPath' | 'physicalDirectoryPath' | 'confirmedDirectoryPaths' | 'readError'>

export type ScratchTopicList = ScratchTopicSnapshot[] & { issues?: string[] }
/** Plain envelope survives Electron IPC and contextBridge; list attributes do not. */
export type ScratchTopicListResponse = { topics: ScratchTopicSnapshot[]; issues: string[] }

export type TopicWikiSnapshot = {
  path: string
  content: string
  version: string
  source: 'default' | 'user'
  enabled: boolean
  updatedAt: number | null
}

export function isPmoTopicId(topicId: string): boolean {
  return topicId === PMO_TEAMS_TOPIC_ID
}

function trimTrailingSeparators(path: string): string {
  return path.replace(/[\\/]+$/, '') || path
}

export function scratchTopicStorageRoots(scratchRoot: string): { legacy: string; topics: string; motes: string } {
  const legacy = trimTrailingSeparators(scratchRoot)
  const index = Math.max(legacy.lastIndexOf('/'), legacy.lastIndexOf('\\'))
  const parent = legacy.slice(0, index + 1)
  return { legacy, topics: `${parent}topics`, motes: `${parent}motes` }
}

function absoluteDirectory(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\')
}

function directoryChild(root: string, child: string): string {
  if (root.startsWith('/')) return root.replace(/\/+$/, '') + '/' + child
  return `${trimTrailingSeparators(root)}${root.includes('\\') && !root.includes('/') ? '\\' : '/'}${child}`
}

export function scratchTopicIdentityPath(workspace: { path: string }, topic: Pick<ScratchTopicSnapshot, 'directoryPath' | 'identityDirectoryPath'>): string {
  return topic.identityDirectoryPath ?? (absoluteDirectory(topic.directoryPath) ? topic.directoryPath : directoryChild(workspace.path, topic.directoryPath))
}

export function scratchTopicPhysicalPath(workspace: { path: string }, topic: Pick<ScratchTopicSnapshot, 'directoryPath' | 'physicalDirectoryPath'>): string {
  return topic.physicalDirectoryPath ?? (absoluteDirectory(topic.directoryPath) ? topic.directoryPath : directoryChild(workspace.path, topic.directoryPath))
}

export function scratchTopicLogicalPath(workspace: { path: string }, topic: Pick<ScratchTopicSnapshot, 'id'> & { directoryPath?: string | null }): string | null {
  if (typeof topic.directoryPath !== 'string' || !topic.directoryPath) return null
  const name = scratchTopicDirectoryName(topic.id)
  return topic.directoryPath === name || scratchTopicIdFromWorkspacePath(workspace.path, topic.directoryPath) === topic.id ? name : null
}

/** Convert a logical file address for copy/new terminals; filesystem authority remains in Main. */
export function scratchWorkspaceFilePath(workspace: { id: string; path: string }, topics: readonly ScratchTopicSnapshot[] | null | undefined, path: string): string | null {
  if (path.startsWith('/') || (!workspace.path.startsWith('/') && path.includes('\\')) || path.split('/').some(part => part === '.' || part === '..')) return null
  if (workspace.id !== SCRATCH_WORKSPACE_ID || !path) return path ? directoryChild(workspace.path, path) : workspace.path
  const [name, ...parts] = path.split('/')
  const id = scratchTopicIdFromDirectoryName(name!)
  if (!id) return directoryChild(workspace.path, path)
  const topic = topics?.find(item => item.id === id)
  if (!topic || topic.readError && (!topic.physicalDirectoryPath ||
      !topic.confirmedDirectoryPaths?.includes(topic.physicalDirectoryPath))) return null
  const physical = scratchTopicPhysicalPath(workspace, topic)
  return parts.length ? directoryChild(physical, parts.join('/')) : physical
}

type ScratchTopicPathIndex = (scratchRoot: string, workspacePath: string) => string | null

/** For readers sharing one immutable publication. Raw arrays stay live on every lookup. */
export function indexScratchTopicPaths(topics: readonly ScratchTopicSnapshot[]): ScratchTopicPathIndex {
  const byPath = new Map<string, string | null>(), firstById = new Map<string, ScratchTopicSnapshot>()
  for (const topic of topics) {
    if (!firstById.has(topic.id)) firstById.set(topic.id, topic)
    const paths = new Set(topic.confirmedDirectoryPaths)
    if (topic.identityDirectoryPath !== undefined) paths.add(topic.identityDirectoryPath)
    if (topic.physicalDirectoryPath !== undefined) paths.add(topic.physicalDirectoryPath)
    for (const path of paths) byPath.set(path, byPath.has(path) ? null : topic.id)
  }
  return (root, path) => {
    const exact = byPath.get(path)
    return exact !== undefined ? exact : logicalTopicId(root, path, id => firstById.get(id))
  }
}

export function scratchTopicIdFromWorkspacePath(
  scratchRoot: string,
  workspacePath: string,
  topics?: readonly ScratchTopicSnapshot[] | ScratchTopicPathIndex | null
): string | null {
  if (typeof topics === 'function') return topics(scratchRoot, workspacePath)
  if (topics) {
    const matches = topics.filter(topic => topic.confirmedDirectoryPaths?.includes(workspacePath) || topic.identityDirectoryPath === workspacePath || topic.physicalDirectoryPath === workspacePath)
    if (matches.length) return matches.length === 1 ? matches[0]!.id : null
  }
  return logicalTopicId(scratchRoot, workspacePath, topics ? id => topics.find(item => item.id === id) : undefined)
}

function logicalTopicId(scratchRoot: string, workspacePath: string, firstById?: (id: string) => ScratchTopicSnapshot | undefined): string | null {
  for (const root of Object.values(scratchTopicStorageRoots(scratchRoot))) {
    if (!workspacePath.startsWith(`${root}/`) && !workspacePath.startsWith(`${root}\\`)) continue
    const relative = workspacePath.slice(root.length + 1)
    if (!relative || relative.includes('/') || relative.includes('\\')) return null
    const id = scratchTopicIdFromDirectoryName(relative)
    if (id && firstById) {
      const topic = firstById(id)
      return topic && topic.confirmedDirectoryPaths === undefined && !topic.readError ? id : null
    }
    return id
  }
  return null
}

export function workspaceOwnsSessionPath(
  workspace: { id: string; hostId: string; path: string },
  session: { hostId: string; workspacePath: string },
  topics?: readonly ScratchTopicSnapshot[] | ScratchTopicPathIndex | null
): boolean {
  if (workspace.hostId !== session.hostId) return false
  if (workspace.path === session.workspacePath) return true
  return workspace.id === SCRATCH_WORKSPACE_ID &&
    scratchTopicIdFromWorkspacePath(workspace.path, session.workspacePath, topics) !== null
}

/** Saved public topic copy only. Missing title stays unknown; UI may add a display fallback. */
export function topicPublicCopy(content: string): { title: string | null; summary: string } {
  const lines = content.split(/\r?\n/)
  const title = lines.find(line => /^#\s+\S/.test(line))?.replace(/^#\s+/, '').trim() || null
  const summary = lines.find(line => { const value = line.trim(); return !!value && !value.startsWith('#') })?.trim() ?? ''
  return { title, summary }
}
