import { composerCommandCandidates } from '@agentmux/client-ui/composer-command-candidates'
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { AgentSkill } from '@agentmux/core'
import type { ComposerSuggestion } from '@agentmux/client-ui/components/AgentComposer'
import type { ComposerInsertionHandle } from '@agentmux/client-ui/composer-insertion'
import { encodeSemanticReference } from '@agentmux/client-ui/composer-semantic-reference'
import { composerSkillCandidate } from '@agentmux/client-ui/composer-skill-candidates'
import { formatFileReferences } from '@agentmux/client-ui/composer-file-reference'
import { resolveComposerInputConfig } from '@agentmux/client-ui/composer-input-config'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { resolveComposerShortcuts } from '../../../shared/composer-shortcut-library'
import type { AppConfig, WorkspaceDirectoryEntry, WorkspaceRecord } from '../../../shared/contracts'
import { ConversationMessageAvatar } from '../components/ConversationMessageAvatar'
import { SemanticIcon } from '../components/semantic-icons'
import { useAppStoreWhen } from './use-observed-app-store'
import { api } from './api'
import { readComposerDirectory } from './source-files-discovery'
import type { SpaceMountRecord } from '../../../shared/space-mount'
import { createAgentDirectorySelector, filterAgentDirectory } from './agent-directory'
import { formatRelativeAge } from './relative-age'

export type ComposerCandidateQuery = { kind: 'command' | 'skill' | 'reference' | 'keyword'; query: string }
type Resource<T> = { scope: string; value: T[]; loading: boolean; error: string | null }
export type ComposerSkillDirectory = Pick<Resource<AgentSkill>, 'value' | 'loading' | 'error'>
const EMPTY: never[] = []

export function skillChoices(skills: readonly AgentSkill[], surface: 'completion' | 'picker') {
  const counts = new Map<string, number>()
  for (const { name } of skills) counts.set(name, (counts.get(name) ?? 0) + 1)
  return skills.map(skill => {
    const source = skill.source === 'project' ? 'Project' : 'User'
    const version = skill.version ? `Version ${skill.version}` : ''
    const description = skill.description.trim()
    const origin = version ? `${source} · ${version}` : source
    // Keep the distinguishing source visible even when the description overflows.
    if (counts.get(skill.name)! > 1) {
      return { skill, contextLabel: description ? `${origin} · ${skill.path}` : origin, description: description || skill.path }
    }
    if (surface === 'completion' && description) return { skill, contextLabel: version, description }
    return { skill, contextLabel: '', description: [description, origin, skill.path].filter(Boolean).join(' · ') }
  })
}

export function skillComposerSuggestion(skill: AgentSkill): ComposerSuggestion {
  const { kind, ...candidate } = composerSkillCandidate(skill)
  return { ...candidate,
    icon: <SemanticIcon name={kind === 'component' ? 'object.component' : 'object.skill'} size={15} /> }
}

/** Data from existing owners, read only for the actual open completion or explicit tool action. */
export function useComposerCandidates({ scope: callerScope, active, config, resourceWorkspace, runtimeWorkspace, resourceIssue, resourceDirectory, projectMount, providerId, sessionId, sessionHostId, originalSkills, commands = EMPTY, insertion }: {
  scope: string; active: boolean; config: Pick<AppConfig, 'composerShortcuts' | 'messageToolCompletion'> | null
  resourceWorkspace: WorkspaceRecord | undefined; runtimeWorkspace: WorkspaceRecord | undefined
  resourceIssue?: string | undefined; resourceDirectory?: string | undefined
  projectMount?: SpaceMountRecord | null | undefined
  providerId?: string | undefined; sessionId?: string | undefined; sessionHostId?: string | undefined
  originalSkills?: (() => Promise<AgentSkill[]>) | undefined
  commands: readonly { text: string; description: string }[] | undefined
  insertion: RefObject<ComposerInsertionHandle | null>
}) {
  const workspace = resourceWorkspace
  const scope = JSON.stringify([callerScope, sessionId, sessionHostId, providerId, workspace?.id, workspace?.hostId, workspace?.path, resourceDirectory,
    runtimeWorkspace?.id, runtimeWorkspace?.hostId, runtimeWorkspace?.path])
  const inputConfig = resolveComposerInputConfig(config?.messageToolCompletion)
  const [request, setRequest] = useState<{ scope: string; query: ComposerCandidateQuery | null } | null>(null)
  const query = request?.scope === scope && active ? request.query : null
  const onCompletionQuery = useCallback((query: ComposerCandidateQuery | null) => { setRequest({ scope, query: active ? query : null }) }, [scope, active])
  const [skills, setSkills] = useState<Resource<AgentSkill> | null>(null)
  const [files, setFiles] = useState<Resource<WorkspaceDirectoryEntry> | null>(null)
  const [revision, retry] = useState(0)
  const current = useRef(scope); current.current = scope
  const skillGeneration = useRef(0)
  const loadSkills = useCallback(async () => {
    const generation = ++skillGeneration.current
    const isCurrent = () => current.current === scope && generation === skillGeneration.current
    setSkills(previous => ({ scope, value: previous?.scope === scope ? previous.value : [], loading: true, error: null }))
    try {
      const value = originalSkills ? await originalSkills() : sessionId && sessionHostId ? await api.ui.listAgentSkills(sessionHostId, sessionId) : []
      if (!isCurrent()) return []
      setSkills({ scope, value, loading: false, error: null }); return value
    } catch (error) {
      if (!isCurrent()) return []
      setSkills(previous => ({ scope, value: previous?.scope === scope ? previous.value : [], loading: false, error: presentError(error) }))
      throw error
    }
  }, [scope, sessionId, sessionHostId, originalSkills])
  const kind = active ? query?.kind : undefined
  useEffect(() => {
    if (kind === 'skill') void loadSkills().catch(() => {})
  }, [kind, loadSkills, revision])
  // Path completion reads just the named directory. It does not recursively walk the project.
  const requestedDirectory = kind === 'reference' && query?.query.includes('/') ? query.query.slice(0, query.query.lastIndexOf('/')) : ''
  const directory = resourceDirectory && (!requestedDirectory || requestedDirectory === resourceDirectory || requestedDirectory.startsWith(resourceDirectory + '/'))
    ? requestedDirectory || resourceDirectory
    : resourceDirectory && requestedDirectory ? `${resourceDirectory}/${requestedDirectory}` : requestedDirectory
  const fileScope = JSON.stringify([scope, workspace?.id, projectMount, directory])
  useEffect(() => {
    if (kind !== 'reference' || !workspace) return
    const controller = new AbortController()
    setFiles(previous => ({ scope: fileScope, value: previous?.scope === fileScope ? previous.value : [], loading: true, error: null }))
    void readComposerDirectory(workspace, directory, projectMount, controller.signal).then(value => {
      if (!controller.signal.aborted) setFiles({ scope: fileScope, value, loading: false, error: null })
    }, error => {
      if (!controller.signal.aborted) setFiles(previous => ({ scope: fileScope, value: previous?.scope === fileScope ? previous.value : [], loading: false, error: presentError(error) }))
    })
    return () => controller.abort()
  }, [kind, workspace?.id, fileScope, directory, revision])
  useEffect(() => () => { skillGeneration.current++ }, [scope])

  // Keep the directory subscription dormant unless the editor actually requests references.
  const referenceOpen = kind === 'reference'
  const readAgents = useMemo(() => referenceOpen ? createAgentDirectorySelector() : null, [referenceOpen])
  const directoryEntries = useAppStoreWhen(referenceOpen, state => readAgents?.(state) ?? EMPTY)
  const agents = useMemo<ComposerSuggestion[]>(() => {
    const now = Date.now()
    const matches = filterAgentDirectory(directoryEntries, query?.query ?? '')
    const names = new Set<string>(), repeatedNames = new Set<string>()
    const ids = new Set<string>(), repeatedIds = new Set<string>()
    for (const { name, agentSessionId } of matches) {
      if (names.has(name)) repeatedNames.add(name)
      if (ids.has(agentSessionId)) repeatedIds.add(agentSessionId)
      names.add(name)
      ids.add(agentSessionId)
    }
    return matches.map(entry => {
      const { agentSessionId, name, pinned, lastActivityAt, recap } = entry
      const location = [entry.hostLabel, entry.projectName || entry.workspacePath].filter(Boolean).join(' · ')
      const identity = repeatedIds.has(agentSessionId) ? entry.runtimeId ?? entry.hostId : agentSessionId
      const qualifier = repeatedNames.has(name) ? identity : null
      const at = lastActivityAt === null ? null : new Date(lastActivityAt)
      return {
        id: JSON.stringify([entry.hostId, entry.runtimeId, agentSessionId]), text: `@${name}`, label: name,
        ...(qualifier ? { contextLabel: qualifier } : {}), description: recap || location,
        group: 'Agents', layout: 'list', searchText: entry.searchText,
        ...(!entry.reference ? { unavailableReason: 'An exact link to this Agent is unavailable.' }
          : { insertText: encodeSemanticReference({ kind: 'agent', token: `@${name}`, label: name, reference: entry.reference }) }),
        icon: <span title={`${location} · ${agentSessionId}`}><ConversationMessageAvatar speaker={{ role: 'agent', id: agentSessionId }} name={name} providerId={entry.providerId}
          project={entry.project} mote={entry.mote} size={18} /></span>,
        accessory: pinned || at ? <>
          {pinned ? <span role="img" aria-label="Pinned" title="Pinned"><SemanticIcon name="action.pin" size={12} /></span> : null}
          {at ? <time dateTime={at.toISOString()} title={at.toLocaleString()} aria-label={`Last activity · ${at.toLocaleString()}`}>{formatRelativeAge(now - at.getTime())}</time> : null}
        </> : undefined
      }
    })
  }, [directoryEntries, query?.query])
  const references = useMemo<ComposerSuggestion[]>(() => {
    if (!referenceOpen) return []
    const entries = files?.scope === fileScope ? files.value : EMPTY
    const relative = (path: string) => resourceDirectory && (path === resourceDirectory || path.startsWith(resourceDirectory + '/'))
      ? path.slice(resourceDirectory.length + 1) : path
    return [...agents, ...entries.map(entry => ({ id: `file:${workspace?.id}:${entry.path}`, text: `@${relative(entry.path)}`, label: entry.name,
      description: entry.path, group: 'Files / Folders', searchText: entry.path,
      insertText: entry.isDirectory ? `${inputConfig.reference ?? '@'}${relative(entry.path)}/`
        : formatFileReferences([relative(entry.path)], workspace?.path),
      keepOpen: entry.isDirectory,
      icon: <SemanticIcon name={entry.isDirectory ? 'object.folder' : 'object.file'} size={15} /> }))]
  }, [referenceOpen, agents, files, fileScope, workspace?.id, workspace?.path, inputConfig.reference])

  // The toolbar also consumes these choices when no completion query is open.
  const prompts = resolveComposerShortcuts(config)
  const candidates = useMemo(() => {
    const { shortcuts, commands: items, promptKeywords } = composerCommandCandidates(prompts, providerId, commands)
    const withIcon = (item: ComposerSuggestion): ComposerSuggestion => ({ ...item, icon: <SemanticIcon name="object.subcommand" size={15} /> })
    return { prompts: shortcuts, commands: items.map(withIcon), promptKeywords: promptKeywords.map(withIcon) }
  }, [prompts, providerId, commands])
  const insertCandidate = useCallback(async (item: ComposerSuggestion) => {
    if (current.current !== scope) return
    await insertion.current?.insert(() => current.current === scope ? item.insertText ?? item.text : null, { separate: true })
  }, [scope, insertion])
  const skillState = skills?.scope === scope ? skills : null
  const skillValues = skillState?.value
  const skillCandidates = useMemo(() => skillValues ? skillChoices(skillValues, 'completion').map(({ skill, description, contextLabel }) =>
    ({ ...skillComposerSuggestion(skill), description, contextLabel })) : EMPTY, [skillValues])
  const fileState = files?.scope === fileScope ? files : null
  const source = kind === 'skill' ? skillState : kind === 'reference' && workspace ? fileState : null
  const completionFeedback = kind === 'reference' && !workspace && resourceIssue ? <span role="status">{resourceIssue}</span>
    : source?.loading ? <span role="status">{kind === 'skill' ? 'Reading skills…' : 'Reading this directory…'}</span>
    : source?.error ? <span role="status">{kind === 'skill' ? 'Skills' : 'Files'}: {source.error} <button type="button" onClick={() => retry(value => value + 1)}>Retry</button></span> : null
  return { scope, completionConfig: inputConfig, ...candidates,
    skills: skillCandidates, references, onCompletionQuery, completionFeedback,
    skillDirectory: skillState, loadSkills, insertCandidate }
}
