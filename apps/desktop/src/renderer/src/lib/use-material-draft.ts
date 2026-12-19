import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { prepareAgentDeriveInputs, type AgentDerivedAction } from '@agentmux/core/agent-derived-actions'
import { conversationRevision } from '@agentmux/core/conversation'
import { useAppStore } from '../store'
import { deriveRuntimeId } from './derive-source-identity'
import type { FocusContext } from './focus-context'
import type { StoredInput } from './focus-query-rounds'
import { initializeLauncherState, useLauncherInputReady, useLauncherState } from './launcher-state'
import { agentFor, resolveInput, type MaterialInput } from './material-derive'
import { validMaterialDraft, type MaterialDraft } from './material-review'

type Origin = {
  initial: MaterialInput[]
  draftScope?: string | undefined
  summaryScope?: string | undefined
  sources: readonly FocusContext[]
}

export function materialOrigin(item: MaterialInput): StoredInput {
  const { origin, source } = item
  return !origin.agent.source && !origin.agent.runtimeId && source.runtimeId
    ? { ...origin, agent: { ...origin.agent, runtimeId: source.runtimeId } } : origin
}

export function materialKey(input: StoredInput) {
  const { agent } = input
  return JSON.stringify([agent.hostId, agent.contextId, agent.sid, agent.runtimeId, agent.source,
    input.kind === 'excerpt' ? input.location : 'reference'])
}

function openDraft({ initial, draftScope, summaryScope }: Origin, action: AgentDerivedAction, include: boolean) {
  const items = prepareAgentDeriveInputs(initial).items
  // Fresh object references separate newly opened evidence from persisted references to the same record.
  const inputs = items.map(item => ({ ...materialOrigin(item) }))
  // A changed version in the same round must lead back to the original draft, never silently replace its inputs.
  const direct = draftScope === undefined && inputs.length === 1 && inputs[0]?.kind === 'excerpt' &&
    !inputs[0].agent.source ? inputs[0].agent : undefined
  const key = (runtimeId?: string) => 'focus-materials:' + (draftScope ?? JSON.stringify(inputs.map(({ agent, ...input }) =>
    [agent.hostId, agent.sid, direct ? runtimeId : agent.runtimeId, agent.source, input.kind === 'excerpt' && input.location.record])))
  const draft: MaterialDraft = { action, instructions: {}, inputs, include, target: null }
  const known = new Map(items.map((item, i) => [inputs[i]!, item]))
  const scope = conversationRevision(initial.map(item => conversationRevision([item.kind, item.id, item.revision, item.source])))
  function previousPrompt(id: string) {
    const legacy = id === 'reply-summary' && summaryScope ? 'focus-task-prompt:' + JSON.stringify([summaryScope, id])
      : 'focus-task-prompt:materials:' + scope + ':' + id
    const expected = useLauncherState.getState().drafts[legacy]
    return typeof expected?.prompt === 'string' ? { key: legacy, field: 'prompt' as const, expected } : undefined
  }
  return { key, draft, known, previousPrompt, direct }
}

/** Pin only previously unqualified identities on this exact route. Mounted sources keep their own authority. */
function pinRoute(draft: MaterialDraft, hostId: string, runtimeId: string): MaterialDraft {
  const { inputs, target } = draft
  const unbound = ({ agent }: StoredInput) => agent.hostId === hostId && !agent.source && !agent.runtimeId
  if (!inputs.some(unbound) && (target?.hostId !== hostId || target.runtimeId)) return draft
  return { ...draft,
    inputs: inputs.map(input => unbound(input) ? { ...input, agent: { ...input.agent, runtimeId } } : input),
    target: target?.hostId === hostId && !target.runtimeId ? { ...target, runtimeId } : target }
}

export function useMaterialDraft(origin: Origin, action: AgentDerivedAction, include: boolean) {
  const [opened] = useState(() => openDraft(origin, action, include))
  const ready = useLauncherInputReady()
  const [editing, setDraft] = useState<MaterialDraft>()
  const [runtime, bind] = useState(opened.direct?.runtimeId)
  const observed = useAppStore(state => opened.direct && !runtime ? deriveRuntimeId(state, opened.direct.hostId) : undefined)
  const key = useMemo(() => opened.key(runtime), [opened, runtime])
  const saved = useLauncherState(state => state.drafts[key]?.materials)
  const restored = useMemo(() => !editing && saved && validMaterialDraft(saved) ? saved : undefined, [editing, saved])
  const draft = editing ?? restored ?? opened.draft
  // The open editor stays on the first owner even if another window won the storage slot.
  const review = useMemo(() => opened.direct && !opened.direct.runtimeId && runtime
    ? pinRoute(draft, opened.direct.hostId, runtime) : draft, [opened, runtime, draft])
  const legacy = useMemo(() => opened.previousPrompt(draft.action.id), [opened, draft.action.id, ready])
  const [saveFailed, warn] = useState(false)
  const [contents, setContents] = useState<ReadonlyMap<StoredInput, MaterialInput>>(opened.known)
  // A single native record may first be opened before its Host publishes a Runtime.
  // Claim that one Host/SID/record slot once. Never look up a different Host, Runtime, or presentation by name.
  const checked = useRef(false)
  useLayoutEffect(() => {
    const { direct } = opened, runtimeId = runtime ?? observed
    if (!direct || !runtimeId || checked.current) return
    if (!runtime) bind(runtimeId)
    if (!ready) return
    checked.current = true
    const launcher = useLauncherState.getState(), from = opened.key(), to = opened.key(runtimeId)
    const expected = launcher.drafts[from], pending = expected?.materials
    if (!expected || !pending || !validMaterialDraft(pending) || launcher.drafts[to]?.materials || editing && editing !== pending) return
    const { hostId } = direct
    if (pending.inputs.some(({ agent }) => !agent.source && agent.hostId === hostId && agent.runtimeId && agent.runtimeId !== runtimeId) ||
        pending.target?.hostId === hostId && pending.target.runtimeId && pending.target.runtimeId !== runtimeId) return
    const pinned = pinRoute(pending, hostId, runtimeId)
    warn(!launcher.setMaterialDraft(to, pinned, undefined, { key: from, field: 'materials', expected }))
    if (editing === pending) setDraft(pinned)
  }, [opened, runtime, observed, ready, editing])
  // Don't replace a review the user has already edited if a delayed read discovers an older draft.
  useLayoutEffect(() => {
    if (!ready) void initializeLauncherState().catch(() => {})
  }, [ready])
  const saveIssue = !ready ? 'Saved input is unconfirmed. Your current edits are kept.'
    : saved && !editing && !restored ? 'The saved draft is unreadable. Its original data is kept.'
    : editing && saved !== editing ? 'Another draft was saved. Keep a copy of these edits before closing.'
    : saveFailed ? 'Your draft could not be saved. Keep a copy before closing.' : ''
  const [reading, setReading] = useState(false)
  const [attempt, retry] = useState(0)
  const allowExcerpts = (draft.action.inputConditions?.scope ?? 'references') !== 'references'
  const sources = useRef(origin.sources)
  useLayoutEffect(() => { sources.current = origin.sources }, [origin.sources])
  // A reopened draft verifies even the inputs still visible on the underlying, potentially stale page.
  useEffect(() => {
    const missing = review.inputs.filter(input => (allowExcerpts || input.kind === 'reference') && !contents.has(input))
    setReading(!!missing.length)
    if (!missing.length) return
    const controller = new AbortController(), { signal } = controller
    const found = new Map<StoredInput, MaterialInput>()
    async function read() {
      while (missing.length && !signal.aborted) {
        const input = missing.shift()!
        try {
          const { agent } = input
          if (input.kind === 'reference') agentFor({ hostId: agent.hostId, sessionId: agent.sid!,
            presentationSessionId: agent.contextId, runtimeId: agent.runtimeId })
          found.set(input, await resolveInput(input, sources.current, signal))
        } catch { /* The unverified input stays in its original slot for removal or retry. */ }
      }
    }
    void Promise.all(Array.from({ length: Math.min(3, missing.length) }, read)).then(() => {
      if (signal.aborted) return
      setContents(previous => new Map([...previous, ...found]))
      setReading(false)
    })
    return () => controller.abort()
  }, [review.inputs, allowExcerpts, attempt])
  function update(patch: Partial<MaterialDraft>, item?: MaterialInput) {
    if (item) setContents(previous => new Map(previous).set(item.origin, item))
    const next = { ...review, ...patch }
    // Move the old prompt into the reviewed scope in the same write, keeping other actions' drafts separate.
    const transfer = next.action.id === draft.action.id ? legacy : undefined
    if (transfer && next.instructions[draft.action.id] === undefined)
      next.instructions = { ...next.instructions, [draft.action.id]: transfer.expected.prompt! }
    setDraft(next)
    warn(!useLauncherState.getState().setMaterialDraft(key, next, editing ?? restored, transfer))
  }
  function submitted() {
    if (draft === saved) useLauncherState.getState().setMaterialDraft(key, undefined, saved, legacy)
  }
  const instruction = draft.instructions[draft.action.id] ?? legacy?.expected.prompt ?? draft.action.instruction
  const entries = useMemo(() => review.inputs.map(input => {
    const item = contents.get(input)
    return { key: materialKey(input), input, item: item && { ...item, origin: input } }
  }), [review.inputs, contents])
  function retrySave() {
    if (!ready) void initializeLauncherState().catch(() => {})
    else update({})
  }
  return { draft: review, instruction, entries, update, submitted, saveIssue, retrySave, reading, refresh: () => retry(n => n + 1) }
}
