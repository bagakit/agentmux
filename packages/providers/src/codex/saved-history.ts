import { usageOrigin, usageScope, type RolloutUsage } from './usage-origin.js'
import { codexResponseUsage } from './usage.js'
import { codexTimingKey } from './decode-timing.js'
import { readMessageCandidates, readNativeInputCandidates } from '../jsonl-history-services.js'
import { stat } from 'node:fs/promises'
import { codexTurnOutcome, codexTurnRecordId } from './turn-outcome.js'
import type { AgentSessionHistoryQuestionAnswer, AgentSessionHistoryQuestionRequest, createCodexQuestionProtocol } from './question.js'
import type { NativeHistoryArrayProjection, NativeHistoryItem, NativeHistoryPart, NativeHistoryReaderContext, NativeHistoryTarget,
  NativeHistoryText, NativeJsonlHistoryReader, NativeJsonlHistoryServices } from '../jsonl-history-services.js'

type HistoryContext = NativeHistoryTarget & { workspacePath: string; env: Readonly<NodeJS.ProcessEnv>; limit: number; decodeTiming?(key: string): number | undefined }
type Diagnosis = { code: string; message: string }
type SavedQuestionFields = {
  questionRequest?: AgentSessionHistoryQuestionRequest
  questionDiagnostic?: Diagnosis
  questionAnswers?: AgentSessionHistoryQuestionAnswer[]
}
type SavedNativeItem<Text> = NativeHistoryItem<Text> & SavedQuestionFields & {
  collaboration?: { kind: 'message'; source: NativeHistoryTarget['source']; sender?: string; recipient?: string }
  conversationDiagnostic?: Diagnosis
  conversation?: object
}
type MaterializedItem = NativeHistoryItem<never> & SavedQuestionFields
// One validated file header shared by reverse, exact and changes reads. Only usage
// attribution depends on the Session ID and on the subagent's own history boundary.
type SavedRollout = RolloutUsage & { paginated: boolean; decodeTiming: HistoryContext['decodeTiming'] }
type SavedRecord = { value: Record<string, unknown>; start: number; end: number }
type FinalSpeech<Text> = { parts: NativeHistoryPart<Text>[]; end: number; nativeItemId?: string }
type InputImage = { mimeType: string; byteLength: number; revision: string }

export function codexSavedRecordProjection(isNativeText: (value: unknown) => boolean): NativeHistoryArrayProjection {
  return {
    parentKey: 'payload',
    fields: new Set(['replacement_history', 'replacement_history_metadata']),
    accepts(record) {
      const payload = record.payload
      return record.type === 'compacted' && payload !== null && typeof payload === 'object' &&
        isNativeText(Reflect.get(payload, 'message'))
    }
  }
}
type SavedHistoryReader<Text> = NativeJsonlHistoryReader<Text, MaterializedItem> & {
  inputImageIdentity(value: NativeHistoryText<Text>): Promise<InputImage | undefined>
  recentBefore(markers: readonly string[], maxBytes: number): AsyncIterable<Record<string, unknown> | null>
  readonly recentChangesClipped: boolean
  sourceSizeBytes: number
  readAt(offset: number): Promise<SavedRecord | null>
  readBefore(offset: number): Promise<SavedRecord | null>
  atClosedWriterEnd(): Promise<boolean>
  historyChangesCursor(): Promise<string>
  historyReplayCursor(): Promise<string>
}

export function createCodexSavedHistory<Text extends { length: number }, Context extends HistoryContext,
  Changes extends Context, ChangesPage, Reader extends SavedHistoryReader<Text>>(
  services: Omit<NativeJsonlHistoryServices<Text, Context, MaterializedItem>, 'NativeJsonlHistoryReader'> &
    Pick<ReturnType<typeof createCodexQuestionProtocol>, 'codexQuestionRequest' | 'codexQuestionAnswers'> & {
      NativeJsonlHistoryReader: { open(context: NativeHistoryReaderContext<Context> & { recordProjection?: NativeHistoryArrayProjection }): Promise<Reader> }
      nativeConversationProvenance(parts: readonly NativeHistoryPart<Text>[], source: NativeHistoryTarget['source']): object | undefined
      normalizeSessionHistoryMetrics(value: { metrics: unknown; turnId?: unknown }): object
      nativeTextHead(value: NativeHistoryText<Text>): string
      nativeTextEndsWith(value: NativeHistoryText<Text>, suffix: string): boolean
      nativeTextStartsWith(value: NativeHistoryText<Text>, prefix: string): boolean
      SESSION_HISTORY_MAX_PAGE_BYTES: number
      NATIVE_CONVERSATION_CHANGES_PAGE_RESERVE_BYTES: number
      readNativeConversationChanges(reader: Reader, context: Changes,
        convert: (record: Record<string, unknown>, start: number, end: number) => Promise<(MaterializedItem & { sourceRecordEnd?: number }) | null | undefined>,
        identify: (record: Record<string, unknown>, start: number) => string | null,
        stable: (record: Record<string, unknown>) => boolean): Promise<ChangesPage>
    }
) {
  const { AgentMuxError, NativeJsonlHistoryReader, readNativeConversationChanges, nativeConversationProvenance,
    normalizeSessionHistoryMetrics, isNativeText, nativeJsonStringify, nativeTextConcat, nativeTextStartsWith,
    codexQuestionRequest, codexQuestionAnswers, SESSION_HISTORY_MAX_PAGE_BYTES, NATIVE_CONVERSATION_CHANGES_PAGE_RESERVE_BYTES } = services
  const recordProjection = codexSavedRecordProjection(isNativeText)

  type RecordContext = Omit<Context, 'cursor' | 'limit' | 'transcriptPath'> & { transcriptPath?: string; recordId: string; turnId?: string }

  const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {}
  const text = (value: unknown) => isNativeText(value) ? value : value === undefined ? '' : nativeJsonStringify(value)

  const sameSource = (payload: Record<string, unknown>, nativeSessionId: string) =>
    (payload.thread_id === undefined || payload.thread_id === nativeSessionId) &&
    (payload.session_id === undefined || payload.session_id === nativeSessionId)

  // This standalone commentary directive is recorded twice, as an event and
  // a response. It describes a UI activity, never a turn result or tool receipt.
  function browserCompletionTitle(record: Record<string, unknown>, payload: Record<string, unknown>, nativeSessionId: string) {
    if (payload.phase !== 'commentary' || payload.delivery !== undefined || !sameSource(payload, nativeSessionId) ||
      payload.status !== undefined && payload.status !== 'completed' || object(record.metadata).client_authored === true) return
    let value: unknown
    if (record.type === 'event_msg' && payload.type === 'agent_message') value = payload.message
    else if (record.type === 'response_item' && payload.type === 'message' && payload.role === 'assistant' &&
      Array.isArray(payload.content) && payload.content.length === 1) {
      const part = object(payload.content[0])
      if (part.type !== 'output_text' || part.annotations != null && (!Array.isArray(part.annotations) || part.annotations.length)) return
      value = part.text
    }
    if (!isNativeText(value)) return
    const wire = services.nativeTextHead(value)
    const prefix = '::browser-complete{title='
    if (wire.length !== value.length || !wire.startsWith(prefix + '"') || !wire.endsWith('"}')) return
    try {
      const title: unknown = JSON.parse(wire.slice(prefix.length, -1))
      if (typeof title === 'string' && title.trim() && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(title)) return title
    } catch { /* Preserve malformed commentary as speech. */ }
  }

  function legacyFinal(record: Record<string, unknown>, nativeSessionId: string) {
    const payload = object(record.payload)
    return record.type === 'event_msg' && payload.type === 'agent_message' && payload.phase === 'final_answer' &&
      payload.delivery === undefined && isNativeText(payload.message) &&
      sameSource(payload, nativeSessionId) ? payload.message : undefined
  }

  function completedFinal(record: Record<string, unknown>, nativeSessionId: string) {
    const payload = object(record.payload), item = object(payload.item)
    if (record.type !== 'event_msg' || payload.type !== 'item_completed' || payload.thread_id !== nativeSessionId ||
      typeof payload.turn_id !== 'string' || !payload.turn_id || !sameSource(payload, nativeSessionId) ||
      item.type !== 'AgentMessage' || item.phase !== 'final_answer' || item.delivery !== undefined ||
      typeof item.id !== 'string' || !item.id || !Array.isArray(item.content)) return undefined
    const parts = item.content.map(value => object(value))
    if (!parts.every(part => part.type === 'Text' && isNativeText(part.text))) return undefined
    const body = parts.map(part => part.text as NativeHistoryText<Text>)
    return body.some(part => part.length > 0) ? { id: item.id, body } : undefined
  }

  function finalBookkeeping(record: Record<string, unknown>, nativeSessionId: string, turnId: unknown): boolean {
    const payload = object(record.payload)
    return sameSource(payload, nativeSessionId) && (turnId === undefined || payload.turn_id === undefined || payload.turn_id === turnId) &&
      (record.type === 'token_usage_record' || record.type === 'event_msg' &&
        (payload.type === 'token_count' || payload.type === 'thread_goal_updated' || payload.type === 'thread_settings_applied'))
  }

  function structuredFinal(record: Record<string, unknown>, payload: Record<string, unknown>): boolean {
    return record.type === 'response_item' && payload.type === 'message' && payload.role === 'assistant' && payload.phase === 'final_answer'
  }

  /** Codex persists model context separately from user-visible completed items. */
  async function retainedModelContext(reader: Reader, entry: SavedRecord, nativeSessionId: string): Promise<boolean> {
    const record = entry.value, payload = object(record.payload)
    if (!structuredFinal(record, payload) || !sameSource(payload, nativeSessionId)) return false
    const retained = object(object(record.metadata).retained_source), id = object(retained.id)
    const turn = object(payload.internal_chat_message_metadata_passthrough).turn_id
    if (typeof turn !== 'string' || !turn || (payload.turn_id !== undefined && payload.turn_id !== turn) ||
      typeof payload.id !== 'string' || !payload.id || id.role !== 'assistant' || id.turn_id !== turn || id.message_id !== payload.id ||
      typeof retained.revision !== 'string' || !retained.revision || typeof retained.complete !== 'boolean') return false
    let previous = await reader.readBefore(entry.start)
    while (previous && finalBookkeeping(previous.value, nativeSessionId, turn)) previous = await reader.readBefore(previous.start)
    if (!previous || object(previous.value.payload).turn_id !== turn) return false
    const completion = completedFinal(previous.value, nativeSessionId)
    // Keep the separate context ID, and the established same-ID representation.
    return completion !== undefined && completion.id !== payload.id
  }

  /** A typed completion precedes its model-context copy. Legacy encodes its Text parts as consecutive final events. */
  async function finalSpeech(reader: Reader, nativeSessionId: string, paginated: boolean, record: Record<string, unknown>, start: number, end: number):
    Promise<FinalSpeech<Text> | 'waiting' | undefined> {
    const canonical = paginated ? completedFinal(record, nativeSessionId) : undefined
    const first = paginated ? undefined : legacyFinal(record, nativeSessionId)
    if (first === undefined && !canonical) return undefined
    let turnId = object(record.payload).turn_id
    const sameTurn = (payload: Record<string, unknown>) => turnId === undefined || payload.turn_id === undefined || payload.turn_id === turnId
    const sameResponse = (payload: Record<string, unknown>) => {
      const responseTurn = object(payload.internal_chat_message_metadata_passthrough).turn_id
      return sameSource(payload, nativeSessionId) && sameTurn(payload) && (turnId === undefined || responseTurn === undefined || responseTurn === turnId) &&
        (!canonical || payload.id === undefined || payload.id === canonical.id)
    }
    let next = await reader.readAt(end)
    if (first !== undefined) {
      // The ordinary pair resolves locally. Only possible continuations need the preceding frame.
      if (next) {
        const following = object(next.value.payload)
        if (structuredFinal(next.value, following) && sameResponse(following)) return undefined
      }
      let previous = await reader.readBefore(start)
      while (previous && finalBookkeeping(previous.value, nativeSessionId, turnId)) previous = await reader.readBefore(previous.start)
      if (previous && sameTurn(object(previous.value.payload)) && legacyFinal(previous.value, nativeSessionId) !== undefined) return undefined
    }
    const body = canonical?.body ?? [first!]
    let last = end
    const finish = (): FinalSpeech<Text> | undefined => {
      if (!body.some(part => part.length > 0)) return undefined
      return { end: last, ...(canonical ? { nativeItemId: canonical.id } : {}),
        parts: [{ kind: 'text', text: nativeTextConcat(...body) }] }
    }
    for (; next; next = await reader.readAt(next.end)) {
      const payload = object(next.value.payload)
      if (finalBookkeeping(next.value, nativeSessionId, turnId)) continue
      if (!sameSource(payload, nativeSessionId)) return undefined
      const part = first !== undefined && sameTurn(payload) ? legacyFinal(next.value, nativeSessionId) : undefined
      if (part !== undefined) {
        turnId ??= payload.turn_id
        body.push(part)
        last = next.end
        continue
      }
      const boundary = next.value.type === 'turn_context' || next.value.type === 'event_msg' &&
        (payload.type === 'task_started' || payload.type === 'task_complete' || payload.type === 'turn_aborted')
      if (boundary || canonical && completedFinal(next.value, nativeSessionId)) return finish()
      if (structuredFinal(next.value, payload)) return sameResponse(payload) ? undefined : finish()
      return undefined
    }
    return await reader.atClosedWriterEnd() ? finish() : 'waiting'
  }

  const unconfirmedUsage = () => ({ metricsDiagnostic: { code: 'NATIVE_HISTORY_METRICS_SOURCE_UNCONFIRMED',
    message: 'The native usage source or history boundary is unconfirmed. The original record remains readable.' } })

  function metrics(record: Record<string, unknown>, payload: Record<string, unknown>, rollout: SavedRollout): object {
    const origin = usageOrigin(record, payload, rollout)
    if (origin === 'unconfirmed') return unconfirmedUsage()
    if (origin === 'inherited') return {}
    if (record.type !== 'token_usage_record') {
      if (payload.type === 'task_started') return payload.turn_id
        ? normalizeSessionHistoryMetrics({ turnId: payload.turn_id, metrics: { scope: 'turn', turnStart: true } }) : {}
      return payload.duration_ms === undefined ? {} : normalizeSessionHistoryMetrics({
        turnId: payload.turn_id, metrics: { scope: 'turn', durationMs: payload.duration_ms,
          timeToFirstTokenMs: payload.time_to_first_token_ms }
      })
    }
    // This record reports a cumulative whole-turn snapshot. Keep each native snapshot,
    // never sum them or replace them with token_count.info.last_token_usage (one response).
    const usage = object(payload.turn_token_usage)
    const response = codexResponseUsage(object(payload.usage))
    const key = rollout.decodeTiming && response && response.outputTokens > 1
      ? codexTimingKey(payload.thread_id, payload.turn_id, payload.response_id) : undefined
    const generationMs = key ? rollout.decodeTiming?.(key) : undefined
    return normalizeSessionHistoryMetrics({ turnId: payload.turn_id, metrics: { scope: 'turn',
      ...(payload.response_id && response
        ? { response: { id: payload.response_id, model: payload.model, ...response, generationMs } } : {}),
      usage: {
        inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, totalTokens: usage.total_tokens,
        cachedInputTokens: usage.cached_input_tokens, reasoningOutputTokens: usage.reasoning_output_tokens
      }
    } })
  }

  function systemMessage(payload: Record<string, unknown>): { kind: 'system-message'; title: string } | undefined {
    if (payload.role === 'system' || payload.role === 'developer') return { kind: 'system-message', title: 'System instructions' }
    if (payload.role !== 'user') return undefined
    // Only the native structured content kinds identify injected context. Textual
    // wrappers and unknown/mixed metadata remain original user speech.
    const kinds = object(payload.internal_chat_message_metadata_passthrough).content_item_kinds
    if (!Array.isArray(kinds) || kinds.length === 0 || !kinds.every(kind =>
      kind === 'environments.environment_context' || kind === 'agents_md.instructions')) return undefined
    return { kind: 'system-message', title: kinds.includes('agents_md.instructions') ? 'System instructions' : 'Runtime context' }
  }

  function contentParts(content: unknown, userInput = false): NativeHistoryPart<Text>[] {
    if (isNativeText(content)) return [{ kind: 'text', text: content }]
    if (!Array.isArray(content)) return content === undefined ? [] : [{ kind: 'text', text: nativeJsonStringify(content), contentEligibility: 'unconfirmed' }]
    return content.map(value => {
      const part = object(value)
      if (['input_text', 'output_text', 'text', 'summary_text'].includes(String(part.type)) && isNativeText(part.text)) {
        return { kind: 'text', text: part.text }
      }
      if (part.type === 'input_image' && isNativeText(part.image_url)) return { kind: 'resource', resourceType: 'image', reference: part.image_url }
      if (userInput) {
        const reference = part.type === 'image' ? part.image_url : part.type === 'audio' ? part.audio_url : part.path
        const resourceType = part.type === 'image' || part.type === 'local_image' ? 'image'
          : part.type === 'audio' || part.type === 'local_audio' ? 'audio'
          : part.type === 'skill' || part.type === 'mention' ? 'file' : undefined
        if (resourceType && isNativeText(reference)) return { kind: 'resource', resourceType, reference,
          ...(typeof part.name === 'string' ? { label: part.name } : {}) }
      }
      return { kind: 'text', text: nativeJsonStringify(value), contentEligibility: 'unconfirmed' }
    })
  }

  /** Reading presentation only: original text and native actor facts remain independent. */
  function collaborationContentParts(content: unknown, sender?: string, recipient?: string): NativeHistoryPart<Text>[] {
    return contentParts(content).map((part, index) => {
      if (part.kind !== 'text') return part
      const original = Array.isArray(content) ? object(content[index]) : {}
      if (original.type === 'encrypted_content' && isNativeText(original.encrypted_content) &&
        Object.keys(original).every(key => key === 'type' || key === 'encrypted_content')) {
        return { ...part, readingRange: { start: 0, end: 0 } }
      }
      // Only the leading native envelope with both exact native participants is
      // redundant for reading. Unknown wrappers and later body text stay intact.
      if (index === 0 && sender !== undefined && recipient !== undefined) {
        for (const type of ['MESSAGE', 'NEW_TASK', 'FINAL_ANSWER']) {
          const prefix = `Message Type: ${type}\nTask name: ${recipient}\nSender: ${sender}\nPayload:\n`
          if (nativeTextStartsWith(part.text, prefix)) return { ...part, readingRange: { start: prefix.length, end: part.text.length } }
        }
      }
      return part
    })
  }

  const validActor = (value: unknown): value is string => typeof value === 'string' && value.length > 0 &&
    value.length <= 16_384 && !/[\u0000-\u001f\u007f]/u.test(value)

  // Only aligned native provenance identifies an injected message. The same
  // text can be quoted by a user, an instruction or a hook.
  function injectedMessage(record: Record<string, unknown>, payload: Record<string, unknown>, nativeSessionId: string) {
    if ((payload.role !== 'user' && payload.role !== 'developer') || !sameSource(payload, nativeSessionId) ||
      object(record.metadata).client_authored !== false || !Array.isArray(payload.content) ||
      payload.content.length !== 1 || object(payload.content[0]).type !== 'input_text') return
    const metadata = object(payload.internal_chat_message_metadata_passthrough)
    const kinds = metadata.content_item_kinds, entries = metadata.content_item_metadata
    if (!Array.isArray(kinds) || kinds.length !== 1 || !Array.isArray(entries) || entries.length !== 1) return
    const origin = object(object(entries[0]).provenance)
    if (payload.role === 'user' && kinds[0] === 'multi_agent.subagent_notification' &&
      origin.type === 'tool' && origin.namespace === 'multi_agent_v1') return 'subagent-notification'
    if (payload.role === 'developer' && kinds[0] === 'exec.command_sessions' && origin.type === 'harness' &&
      origin.hook === false && isNativeText(object(payload.content[0]).text)) return 'command-sessions'
  }

  // The recorded v1 envelope has a fixed field order. Preserve the wire for
  // Copy, including JSON escapes. Large bodies stay in their source resource.
  function notificationReport(value: NativeHistoryText<Text>) {
    const head = services.nativeTextHead(value)
    const prefix = '<subagent_notification>\n{"agent_path":'
    const separator = ',"status":{"completed":'
    const suffix = '}}\n</subagent_notification>'
    if (!head.startsWith(prefix) || !services.nativeTextEndsWith(value, '"' + suffix)) return
    const boundary = head.indexOf(separator, prefix.length)
    if (boundary < 0) return
    const start = boundary + separator.length, end = value.length - suffix.length
    if (head[start] !== '"' || end < start + 2) return
    try {
      const sender: unknown = JSON.parse(head.slice(prefix.length, boundary))
      if (!validActor(sender)) return
      if (typeof value === 'string' && typeof JSON.parse(value.slice(start, end)) !== 'string') return
      return { sender, readingRange: { start, end, jsonString: true as const } }
    } catch { return }
  }

  function mcpFileParts(payload: Record<string, unknown>, nativeItem: Record<string, unknown>): NativeHistoryPart<Text>[] | undefined {
    const result = object(nativeItem.result)
    if (!Array.isArray(result.content)) return undefined
    const parts: NativeHistoryPart<Text>[] = []
    const content = result.content.map(value => {
      const block = object(value), resource = object(block.resource), mime = resource.mimeType
      if (block.type !== 'resource' || typeof resource.uri !== 'string' || !resource.uri ||
        !isNativeText(resource.blob) || !resource.blob.length || typeof mime !== 'string' || !mime ||
        mime.toLowerCase().startsWith('image/') || mime.toLowerCase().startsWith('audio/')) return value
      parts.push({ kind: 'resource', resourceType: 'file', contentEligibility: 'public', reference: nativeTextConcat(`data:${mime};base64,`, resource.blob),
        ...(typeof resource.name === 'string' ? { label: resource.name } : {}) })
      // Preserve the original metadata without serializing the same payload twice.
      const { blob: _blob, ...metadata } = resource
      return { ...block, resource: metadata }
    })
    if (!parts.length) return undefined
    parts.push({ kind: 'tool-result', contentEligibility: 'unconfirmed', callId: nativeItem.id as string,
      output: nativeJsonStringify({ ...payload, item: { ...nativeItem, result: { ...result, content } } }),
      ...(nativeItem.status === 'failed' || result.isError === true ? { failed: true } : {}) })
    return parts
  }

  function isCanonicalUser(record: Record<string, unknown>, payload: Record<string, unknown>, nativeItem: Record<string, unknown>,
    nativeSessionId: string, paginated: boolean): boolean {
    return paginated && record.type === 'event_msg' && payload.type === 'item_completed' &&
      payload.thread_id === nativeSessionId && typeof payload.turn_id === 'string' && payload.turn_id.length > 0 &&
      nativeItem.type === 'UserMessage' && typeof nativeItem.id === 'string' && nativeItem.id.length > 0 && Array.isArray(nativeItem.content)
  }

  // These ResponseItems carry the full native envelope in history. Keep its
  // eligibility unconfirmed, even when the client-side invocation is explicit.
  function clientTool(payload: Record<string, unknown>): NativeHistoryPart<Text> | undefined {
    const { type, call_id: callId } = payload
    if (typeof callId !== 'string' || !callId.trim()) return
    if (type === 'local_shell_call') {
      const action = object(payload.action)
      // A local shell invocation returns an ordinary function_call_output.
      if ((payload.execution === undefined || payload.execution === 'client') && action.type === 'exec' &&
        Array.isArray(action.command) && action.command.every(isNativeText)) {
        return { kind: 'tool-call', callId, name: 'local_shell', input: nativeJsonStringify(payload) }
      }
    }
    if (payload.execution !== 'client') return
    if (type === 'tool_search_call' && isNativeText(object(payload.arguments).query)) {
      return { kind: 'tool-call', callId, name: 'tool_search', input: nativeJsonStringify(payload) }
    }
    if (type === 'tool_search_output' && payload.status === 'completed' && Array.isArray(payload.tools)) {
      return { kind: 'tool-result', callId, name: 'tool_search', output: nativeJsonStringify(payload) }
    }
  }

  function item(record: Record<string, unknown>, start: number, rollout: SavedRollout, projectQuestion = true, final?: FinalSpeech<Text>, retainedContext = false): SavedNativeItem<Text> | null {
    const { nativeSessionId, paginated } = rollout
    const payload = object(record.payload), type = payload.type
    if (record.type === 'session_meta' || record.type === 'turn_context') return null
    const nativeItem = object(payload.item)
    // The declared paginated format records user speech as a completed TurnItem;
    // ResponseItems retain model context. Legacy sources keep their own contract.
    const canonicalUser = isCanonicalUser(record, payload, nativeItem, nativeSessionId, paginated)
    const mcpParts = paginated && record.type === 'event_msg' && type === 'item_completed' &&
      payload.thread_id === nativeSessionId && typeof payload.turn_id === 'string' && payload.turn_id.length > 0 &&
      nativeItem.type === 'McpToolCall' && typeof nativeItem.id === 'string' && nativeItem.id.length > 0 &&
      (nativeItem.status === 'completed' || nativeItem.status === 'failed') ? mcpFileParts(payload, nativeItem) : undefined
    const asyncMessage = record.type === 'event_msg' && type === 'item_completed' &&
      payload.thread_id === nativeSessionId && typeof payload.turn_id === 'string' && payload.turn_id.length > 0 &&
      nativeItem.type === 'AgentMessage' && nativeItem.delivery === 'async'
    let questionRequest: MaterializedItem['questionRequest']
    let questionDiagnostic: MaterializedItem['questionDiagnostic']
    if (asyncMessage && projectQuestion) {
      try { questionRequest = codexQuestionRequest(nativeItem) } catch (error) {
        if (!(error instanceof AgentMuxError) || error.code !== 'INVALID_AGENT_SESSION_HISTORY_PAGE') throw error
        questionDiagnostic = { code: error.code, message: error.message }
      }
    }
    const injected = record.type === 'response_item' && type === 'message' ? injectedMessage(record, payload, nativeSessionId) : undefined
    let kind: SavedNativeItem<Text>['kind'] = 'activity', parts: NativeHistoryPart<Text>[], title: string | undefined
    let collaboration: SavedNativeItem<Text>['collaboration'], conversationDiagnostic: SavedNativeItem<Text>['conversationDiagnostic']
    let contentEligibility: MaterializedItem['contentParts'][number]['contentEligibility'] = 'unconfirmed'
    if (final) {
      contentEligibility = 'public'
      kind = 'assistant-message'
      parts = final.parts
    } else if (asyncMessage) {
      contentEligibility = 'public'
      kind = 'assistant-message'
      // Async delivery is also used for ordinary notifications. Keep the raw
      // event only when its original question details could not be projected.
      parts = nativeItem.questions != null && questionRequest === undefined
        ? [{ kind: 'text', text: nativeJsonStringify(payload), contentEligibility: 'unconfirmed' }]
        : contentParts(Array.isArray(nativeItem.content) ? nativeItem.content.map(value => {
        const part = object(value)
        return part.type === 'Text' ? { ...part, type: 'text' } : value
      }) : nativeItem.content)
    } else if (canonicalUser) {
      kind = 'user-message'
      parts = contentParts(nativeItem.content, true)
    } else if (mcpParts) {
      // Only the typed tool result's file purpose is known; metadata stays unconfirmed.
      parts = mcpParts
    } else if (record.type === 'response_item' && type === 'agent_message') {
      // The native actor paths belong to this source, not to AgentMux's Session registry.
      contentEligibility = 'public'
      collaboration = { kind: 'message', source: { providerId: 'codex', nativeSessionId },
        ...(validActor(payload.author) ? { sender: payload.author } : {}),
        ...(validActor(payload.recipient) ? { recipient: payload.recipient } : {}) }
      parts = collaborationContentParts(payload.content, collaboration.sender, collaboration.recipient)
      if (payload.author !== undefined && !validActor(payload.author) || payload.recipient !== undefined && !validActor(payload.recipient)) {
        conversationDiagnostic = { code: 'NATIVE_COLLABORATION_ATTRIBUTION_UNCONFIRMED',
          message: 'Optional native collaboration attribution is unknown. The original message and reported attribution remain readable.' }
        // Native values may be lazy source text. Preserve them through the existing
        // bounded content/resource materializer rather than serializing metadata eagerly.
        parts.push({ kind: 'text', text: nativeJsonStringify({ author: payload.author, recipient: payload.recipient }), contentEligibility: 'unconfirmed' })
      }
    } else if (injected === 'command-sessions') {
      contentEligibility = 'private'
      title = 'Command sessions'
      parts = contentParts(payload.content)
    } else if (injected === 'subagent-notification') {
      contentEligibility = 'private'
      parts = contentParts(payload.content)
      const part = parts[0]
      const report = part?.kind === 'text' ? notificationReport(part.text) : undefined
      collaboration = { kind: 'message', source: { providerId: 'codex', nativeSessionId },
        ...(report ? { sender: report.sender } : {}) }
      if (report && part?.kind === 'text') part.readingRange = report.readingRange
      else conversationDiagnostic = { code: 'NATIVE_COLLABORATION_ATTRIBUTION_UNCONFIRMED',
        message: 'Unrecognized native report format. The original notification remains readable.' }
    } else if (record.type === 'response_item' && type === 'message') {
      const system = systemMessage(payload)
      const modelContext = retainedContext || paginated && payload.role === 'user'
      contentEligibility = system || modelContext ? 'private'
        : payload.role === 'assistant' ? 'public' : 'unconfirmed'
      title = system?.title
      parts = contentParts(payload.content)
      // As for Claude, an assistant message is speech only when it carries readable content.
      // An empty final_answer (the reply went out through a tool) is a step of the turn.
      const readable = parts.some(part => part.kind === 'text' ? part.text.length > 0 : part.kind === 'resource')
      kind = system?.kind ?? (modelContext ? 'activity' : payload.role === 'user' ? 'user-message'
        : payload.role === 'assistant' ? readable ? 'assistant-message' : 'activity' : 'activity')
      if (!system && modelContext) title = 'Model context'
    } else if (record.type === 'response_item' && type === 'reasoning') {
      contentEligibility = 'public'
      parts = contentParts(payload.summary).map(part => part.kind === 'text' ? { ...part, kind: 'reasoning' } : part)
    } else if (record.type === 'response_item' && (type === 'function_call' || type === 'custom_tool_call')) {
      contentEligibility = 'public'
      parts = [{ kind: 'tool-call', name: typeof payload.name === 'string' ? payload.name : 'tool',
        input: text(type === 'function_call' ? payload.arguments : payload.input),
        ...(typeof payload.call_id === 'string' ? { callId: payload.call_id } : {}) }]
    } else if (record.type === 'response_item' && (type === 'function_call_output' || type === 'custom_tool_call_output')) {
      contentEligibility = 'public'
      parts = [{ kind: 'tool-result', output: text(payload.output), ...(typeof payload.call_id === 'string' ? { callId: payload.call_id } : {}) }]
    } else if (record.type === 'event_msg' && (type === 'user_message' || type === 'agent_message')) {
      contentEligibility = type === 'user_message' ? 'unconfirmed' : 'public'
      parts = [{ kind: 'text', text: text(payload.message) }]
    } else if (record.type === 'event_msg' && type === 'token_count') return null
    else if (record.type === 'compacted' && isNativeText(payload.message)) { parts = [{ kind: 'text', text: payload.message }]; contentEligibility = 'private' }
    else {
      const tool = record.type === 'response_item' ? clientTool(payload) : undefined
      parts = [tool ?? { kind: 'text', text: nativeJsonStringify(payload) }]
    }
    // The saved rollout spells the native text part input_text. Reuse the same
    // complete-reply protocol as indexed history without changing original parts.
    const userContent = canonicalUser ? nativeItem.content : payload.content
    const questionAnswers = kind === 'user-message' ? codexQuestionAnswers(Array.isArray(userContent)
      ? userContent.map(part => object(part).type === 'input_text' ? { ...object(part), type: 'text' } : part)
      : userContent) : undefined
    const timestamp = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : NaN
    const id = final?.nativeItemId ?? codexTurnRecordId(record, start)
    const turnOutcome = codexTurnOutcome(record, nativeSessionId)
    const directTurnId = typeof payload.turn_id === 'string' && payload.turn_id.length > 0 ? payload.turn_id : undefined
    const tool = !!mcpParts || parts[0]?.kind === 'tool-call' || parts[0]?.kind === 'tool-result'
    const metadata = record.type === 'response_item' && (tool || type === 'message' || type === 'agent_message')
      ? object(payload.internal_chat_message_metadata_passthrough) : {}
    const metadataTurnId = typeof metadata.turn_id === 'string' && metadata.turn_id.length > 0 ? metadata.turn_id : undefined
    // Conflicting native facts cannot assign this original record to either turn.
    const conflict = directTurnId && metadataTurnId && directTurnId !== metadataTurnId
    const turnId = conflict ? undefined : directTurnId ?? metadataTurnId
    // A conflicting tool is not an untagged timing boundary for the active turn.
    const unconfirmedTool = tool && (conflict || payload.turn_id != null && !directTurnId ||
      metadata.turn_id != null && !metadataTurnId || usageOrigin(record, payload, rollout) !== 'own')
    const input = canonicalUser && typeof nativeItem.client_id === 'string' && nativeItem.client_id.length > 0
      ? { source: { providerId: 'codex', nativeSessionId }, semanticItemId: nativeItem.id as string, turnId: payload.turn_id as string, clientCorrelation: nativeItem.client_id } : undefined
    const invocation = nativeConversationProvenance(parts, { providerId: 'codex', nativeSessionId })
    const conversation = input ? { ...invocation, nativeInput: input } : invocation
    const phase = asyncMessage ? nativeItem.phase : payload.phase
    const completion = !conflict && !final && !retainedContext ? browserCompletionTitle(record, payload, nativeSessionId) : undefined
    if (completion) {
      kind = 'activity'
      title = record.type === 'event_msg' ? 'Browser activity event' : completion
    }
    return { id, kind, contentParts: parts.map(part => ({ ...part, contentEligibility: mcpParts ? part.contentEligibility ?? 'unconfirmed'
        : contentEligibility === 'public' ? part.contentEligibility ?? 'public' : contentEligibility })),
      ...(completion || injected === 'command-sessions' ? { recordPurpose: 'system-event' as const } : {}),
      ...(record.type === 'token_usage_record' || record.type === 'event_msg' &&
        (type === 'task_started' || type === 'task_complete' || type === 'turn_aborted')
        ? { recordPurpose: 'system-event' as const, ...metrics(record, payload, rollout) } : {}),
      ...(unconfirmedTool ? unconfirmedUsage() : {}),
      ...(conversation ? { conversation } : {}),
      ...(collaboration === undefined ? {} : { collaboration }),
      ...(conversationDiagnostic === undefined ? {} : { conversationDiagnostic }),
      ...(turnOutcome ? { turnOutcome } : {}),
      ...(final || kind === 'assistant-message' && phase === 'final_answer' ? { messagePhase: 'final' as const }
        : kind === 'assistant-message' && phase === 'commentary' ? { messagePhase: 'progress' as const } : {}),
      ...(questionRequest === undefined ? {} : { questionRequest }),
      ...(questionDiagnostic === undefined ? {} : { questionDiagnostic }),
      ...(questionAnswers === undefined ? {} : { questionAnswers }),
      ...(turnId === undefined ? {} : { turnId }),
      ...(Number.isSafeInteger(timestamp) && timestamp >= 0 ? { startedAt: timestamp } : {}),
      ...(title ? { title } : kind === 'activity' ? { title: String(type ?? record.type) } : {}) }
  }

  // Codex's legacy user-input producer writes the typed user ResponseItem, then
  // its UserMessage event carrying the original client correlation. Model context
  // and nearby matching prose have no authority to link an input.
  async function legacyUserRecord(reader: Reader, previous: SavedRecord, event: Record<string, unknown>, nativeSessionId: string) {
    const message = object(previous.value.payload), metadata = object(message.internal_chat_message_metadata_passthrough)
    const content = Array.isArray(message.content) ? message.content.map(object) : []
    const images = Array.isArray(event.images) ? event.images : []
    const kinds = metadata.content_item_kinds, provenance = metadata.content_item_metadata
    if (previous.value.type !== 'response_item' || message.type !== 'message' || message.role !== 'user' ||
      typeof message.id !== 'string' || !message.id || !sameSource(message, nativeSessionId) ||
      typeof metadata.turn_id !== 'string' || !metadata.turn_id || message.turn_id !== undefined && message.turn_id !== metadata.turn_id ||
      event.turn_id !== undefined && event.turn_id !== metadata.turn_id || !Array.isArray(kinds) || kinds.length !== images.length + 1 || kinds[0] !== 'user.text' || content.length !== kinds.length ||
      !Array.isArray(provenance) || provenance.length !== kinds.length || object(object(provenance[0]).provenance).type !== 'user' ||
      content[0]?.type !== 'input_text' || typeof event.message !== 'string' || content[0].text !== event.message) return
    const confirmed: InputImage[] = []
    if (images.length && !(typeof event.client_id === 'string' && event.client_id.startsWith('amux-input-v1.'))) return
    for (const [i, image] of images.entries()) {
      const part = content[i + 1]!
      if (kinds[i + 1] !== 'user.image' || object(object(provenance[i + 1]).provenance).type !== 'user' ||
        part.type !== 'input_image' || part.detail != null && part.detail !== 'high' && part.detail !== 'original' ||
        !isNativeText(image) || !isNativeText(part.image_url)) return
      const original = await reader.inputImageIdentity(part.image_url)
      if (!original) return
      // A literal match proves the same wire image. Deferred ranges have independent physical identities.
      if (image !== part.image_url) {
        const observed = await reader.inputImageIdentity(image)
        if (!observed || observed.revision !== original.revision || observed.byteLength !== original.byteLength || observed.mimeType !== original.mimeType) return
      }
      confirmed.push(original)
    }
    return { id: message.id, turn: metadata.turn_id, ...(confirmed.length ? { images: confirmed } : {}) }
  }
  async function legacyInputObservation(reader: Reader, entry: SavedRecord, payload: Record<string, unknown>, nativeSessionId: string) {
    if (!sameSource(payload, nativeSessionId) || typeof payload.client_id !== 'string' || !payload.client_id ||
      payload.client_id.length > 8192 || !isNativeText(payload.message)) return
    if (payload.images != null && !Array.isArray(payload.images) ||
      payload.image_details != null && !(Array.isArray(payload.image_details) && payload.image_details.length <= (Array.isArray(payload.images) ? payload.images.length : 0) &&
        payload.image_details.every(detail => detail == null || detail === 'high'))) return
    if (['local_images', 'audio', 'local_audio', 'text_elements', 'local_image_details']
      .some(key => payload[key] != null && !(Array.isArray(payload[key]) && payload[key].length === 0))) return
    let previous = await reader.readBefore(entry.start)
    const original = previous && await legacyUserRecord(reader, previous, payload, nativeSessionId)
    if (original) return { source: { providerId: 'codex', nativeSessionId }, semanticItemId: codexTurnRecordId(entry.value, entry.start),
      turnId: original.turn, userMessageRecordId: original.id, clientCorrelation: payload.client_id, ...(original.images ? { images: original.images } : {}) }
    if (Array.isArray(payload.images) && payload.images.length) return
    let turn = payload.turn_id
    if (turn === undefined) {
      if (!previous) return
      const message = object(previous.value.payload)
      const scope = object(message.internal_chat_message_metadata_passthrough).turn_id
      if (previous.value.type === 'response_item' && message.type === 'message' && message.role === 'user') {
        if (!sameSource(message, nativeSessionId)) return
        previous = await reader.readBefore(previous.start)
      }
      if (previous?.value.type !== 'turn_context') return
      const context = object(previous.value.payload)
      if (!sameSource(context, nativeSessionId) || scope !== undefined && scope !== context.turn_id ||
        message.turn_id !== undefined && message.turn_id !== context.turn_id) return
      turn = context.turn_id
    }
    if (typeof turn !== 'string' || !turn) return
    return { source: { providerId: 'codex', nativeSessionId }, semanticItemId: codexTurnRecordId(entry.value, entry.start),
      clientCorrelation: payload.client_id, turnId: turn }
  }

  async function paginatedInputImages(reader: Reader, entry: SavedRecord, nativeSessionId: string) {
    const payload = object(entry.value.payload), user = object(payload.item)
    if (!isCanonicalUser(entry.value, payload, user, nativeSessionId, true) || typeof user.client_id !== 'string' ||
      !user.client_id.startsWith('amux-input-v1.') || !Array.isArray(user.content) || user.content.length < 2) return
    const [first, ...following] = user.content.map(object)
    if (first?.type !== 'text' || !isNativeText(first.text) || first.text_elements != null &&
      !(Array.isArray(first.text_elements) && first.text_elements.length === 0)) return
    const images: InputImage[] = []
    for (const part of following) {
      if (part.type !== 'image' || part.detail != null && part.detail !== 'high' || !isNativeText(part.image_url)) return
      const image = await reader.inputImageIdentity(part.image_url)
      if (!image) return
      images.push(image)
    }
    return images
  }

  async function projectSavedRecord(reader: Reader, rollout: SavedRollout, entry: SavedRecord) {
    const { nativeSessionId, paginated } = rollout
    const decision = await finalSpeech(reader, nativeSessionId, paginated, entry.value, entry.start, entry.end)
    const final = typeof decision === 'object' ? decision : undefined
    const modelContext = paginated && await retainedModelContext(reader, entry, nativeSessionId)
    const original = item(entry.value, entry.start, rollout, true, final, modelContext)
    const payload = object(entry.value.payload)
    const user = object(payload.item)
    const images = paginated && original?.kind === 'user-message' ? await paginatedInputImages(reader, entry, nativeSessionId) : undefined
    const observation = images && original?.turnId ? { source: { providerId: 'codex', nativeSessionId }, semanticItemId: user.id as string,
      turnId: original.turnId, clientCorrelation: user.client_id as string, images } :
      !paginated && entry.value.type === 'event_msg' && payload.type === 'user_message' && payload.client_id
        ? await legacyInputObservation(reader, entry, payload, nativeSessionId) : undefined
    return { pending: decision === 'waiting', item: observation && original ? { ...original, turnId: observation.turnId,
      conversation: { ...original.conversation, nativeInput: observation } } : original,
      ...(final && final.end !== entry.end ? { sourceRecordEnd: final.end } : {}) }
  }

  const requestBudgetDiagnostic = { code: 'CODEX_QUESTION_REQUEST_DETAILS_UNAVAILABLE',
    message: 'Structured question details did not fit this page. The original body is kept; read a smaller history page or the original record for complete question details.' }

  const answerBudgetDiagnostic = { code: 'CODEX_QUESTION_ANSWER_DETAILS_UNAVAILABLE',
    message: 'Answer details did not fit this history page’s existing byte budget. The original reply remains complete and readable/copyable.' }
  const encodedBytes = (value: object) => Buffer.byteLength(JSON.stringify(value))

  /** Admit original bodies first. Retain only the smallest optional details that could fit. */
  function questionPage() {
    const items: MaterializedItem[] = []
    const details = new Map<number, { item: MaterializedItem; bytes: number }>()
    const withdrawn = new Map<number, { bytes: number; diagnostic: Diagnosis }>()
    let detailBytes = 0
    const largestFirst = ([a, left]: [number, { bytes: number }], [b, right]: [number, { bytes: number }]) =>
      right.bytes - left.bytes || b - a

    function trimDetails(budget: number) {
      if (detailBytes <= budget) return
      for (const [index, detail] of [...details].sort(largestFirst)) {
        detailBytes -= detail.bytes
        withdrawn.set(index, { bytes: detail.bytes, diagnostic: detail.item.questionRequest ? requestBudgetDiagnostic : answerBudgetDiagnostic })
        details.delete(index)
        if (detailBytes <= budget) break
      }
    }

    function add(item: MaterializedItem, admit: (body: MaterializedItem) => boolean) {
      const { questionAnswers, questionRequest, ...body } = item
      if (!admit(body)) return false
      if (questionAnswers !== undefined || questionRequest !== undefined) {
        // Each encoded optional property replaces a closing brace with a comma and the property.
        const bytes = encodedBytes({ questionAnswers, questionRequest }) - 1
        details.set(items.length, { item, bytes })
        detailBytes += bytes
        trimDetails(SESSION_HISTORY_MAX_PAGE_BYTES)
      }
      items.push(body)
      return true
    }

    function finish(source: NativeHistoryTarget['source'], nextCursor: string | null, changesCursor?: string, replayCursor?: string) {
      if (details.size || withdrawn.size) {
        let available = SESSION_HISTORY_MAX_PAGE_BYTES - encodedBytes({ source, items, nextCursor, changesCursor, replayCursor })
        trimDetails(available)
        available -= detailBytes
        for (const [index, detail] of details) items[index] = detail.item
        const unreported: string[] = []
        // Report a withdrawal only when doing so leaves the selected details intact.
        for (const [index, { diagnostic }] of [...withdrawn].sort(largestFirst)) {
          const body = items[index]!
          const bytes = body.questionDiagnostic
            ? encodedBytes({ questionDiagnostic: diagnostic }) - encodedBytes({ questionDiagnostic: body.questionDiagnostic })
            : encodedBytes({ questionDiagnostic: diagnostic }) - 1
          if (bytes <= available) {
            items[index] = { ...body, questionDiagnostic: diagnostic }
            available -= bytes
          } else unreported.push(body.id)
        }
        if (unreported.length) console.warn('Codex history question/answer details and their diagnostic did not fit the existing page budget. Original content is preserved.',
          { source, recordIds: unreported })
      }
      return items.reverse()
    }

    return { get length() { return items.length }, add, finish }
  }

  function fitExactQuestionDetails(source: NativeHistoryTarget['source'], item: MaterializedItem): MaterializedItem {
    const page = questionPage()
    page.add(item, () => true)
    return page.finish(source, null)[0]!
  }

  /** One stable per-record decision keeps page, exact resource and changes parts identical. */
  async function materializeSavedItem(reader: Reader, context: NativeHistoryReaderContext<Context>,
    record: Record<string, unknown>, start: number, converted: SavedNativeItem<Text>, rollout: SavedRollout): Promise<MaterializedItem> {
    const value = await reader.materializeItem(converted)
    if (!value.questionRequest) return value
    // Reuse the original changes envelope reserve; optional details must also fit
    // when this exact record is consumed through durable catch-up.
    const maximum = SESSION_HISTORY_MAX_PAGE_BYTES - NATIVE_CONVERSATION_CHANGES_PAGE_RESERVE_BYTES
    const bytes = (item: MaterializedItem) => Buffer.byteLength(JSON.stringify({ source: context.source, items: [item], nextCursor: null }))
    if (bytes(value) <= maximum) return value
    const original = await reader.materializeItem(item(record, start, rollout, false)!)
    const diagnosed = { ...original, questionDiagnostic: { code: requestBudgetDiagnostic.code,
      message: 'Structured question details exceed this record’s reading budget. The complete original native record remains readable and copyable.' } }
    return bytes(diagnosed) <= maximum ? diagnosed : original
  }

  async function open(context: NativeHistoryReaderContext<Context>): Promise<{ reader: Reader; rollout: SavedRollout }> {
    const reader = await NativeJsonlHistoryReader.open({ ...context, recordProjection })
    try {
      const metadata = await reader.readFirst(), payload = object(metadata?.payload)
      if (metadata?.type !== 'session_meta' || payload.id !== context.source.nativeSessionId || typeof payload.cwd !== 'string') {
        throw new AgentMuxError('The saved Codex transcript belongs to another native conversation or directory.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
      }
      if (payload.cwd !== context.workspacePath) {
        // Compare the original Host's physical directory identity. Provider and
        // Core may retain different aliases; neither saved path is rewritten.
        let sameDirectory: boolean
        try {
          const [native, original] = await Promise.all([stat(payload.cwd, { bigint: true }), stat(context.workspacePath, { bigint: true })])
          sameDirectory = native.isDirectory() && original.isDirectory() && native.dev === original.dev && native.ino === original.ino
        } catch {
          throw new AgentMuxError('The original execution directory identity is unconfirmed. The saved source and Agent are retained.', 'AGENT_SESSION_HISTORY_IDENTITY_UNAVAILABLE')
        }
        if (!sameDirectory) throw new AgentMuxError('The saved Codex transcript belongs to another native conversation or directory.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
      }
      // The first metadata is canonical, including forks with copied later metadata.
      // Reuse the identity read; tail pages need no additional scan or format cache.
      return { reader, rollout: {
        nativeSessionId: context.source.nativeSessionId, paginated: payload.history_mode === 'paginated',
        usage: usageScope(payload), decodeTiming: context.decodeTiming
      } }
    } catch (error) { await reader.close(); throw error }
  }

  /** Exact saved rollout is a native source, independent of the availability of an indexed CLI read helper. */
  async function readCodexSavedSessionHistoryPage(context: NativeHistoryReaderContext<Context>) {
    const { reader, rollout } = await open(context)
    try {
      const page = questionPage()
      let entry = await reader.readPrevious()
      const changesCursor = await reader.historyChangesCursor(), replayCursor = await reader.historyReplayCursor()
      while (entry) {
        const { item: converted } = await projectSavedRecord(reader, rollout, entry)
        if (converted) {
          const original = await materializeSavedItem(reader, context, entry.value, entry.start, converted, rollout)
          if (!page.add(original, body => reader.acceptHistoryItem(body, { changesCursor, replayCursor })) || page.length === context.limit) break
        }
        entry = await reader.readPrevious()
      }
      const nextCursor = await reader.nextCursor()
      return { source: context.source, items: page.finish(context.source, nextCursor, changesCursor, replayCursor),
        nextCursor, changesCursor, replayCursor, sourceSizeBytes: reader.sourceSizeBytes }
    } finally { await reader.close() }
  }

  async function readCodexSavedSessionHistoryRecord(context: RecordContext): Promise<MaterializedItem> {
    const { reader, rollout } = await open({ ...context, limit: 1 })
    try {
      const byteIdentity = /^codex-record:(0|[1-9]\d*)$/u.exec(context.recordId)
      if (byteIdentity) {
        const entry = await reader.readAt(Number(byteIdentity[1]))
        const converted = entry && (await projectSavedRecord(reader, rollout, entry)).item
        if (!entry || !converted || converted.id !== context.recordId || context.turnId !== undefined && converted.turnId !== context.turnId) throw new AgentMuxError(
          'The original saved Codex record is unavailable.', 'UNKNOWN_AGENT_SESSION_HISTORY_RECORD')
        await reader.verifyUnchanged()
        return fitExactQuestionDetails(context.source, await materializeSavedItem(reader, { ...context, limit: 1 }, entry.value, entry.start, converted, rollout))
      }
      for (let entry = await reader.readPrevious(); entry; entry = await reader.readPrevious()) {
        const { item: converted } = await projectSavedRecord(reader, rollout, entry)
        if (converted?.id === context.recordId && (context.turnId === undefined || converted.turnId === context.turnId)) {
          await reader.verifyUnchanged()
          return fitExactQuestionDetails(context.source, await materializeSavedItem(reader, { ...context, limit: 1 }, entry.value, entry.start, converted, rollout))
        }
      }
      throw new AgentMuxError('The original saved Codex record is unavailable.', 'UNKNOWN_AGENT_SESSION_HISTORY_RECORD')
    } finally { await reader.close() }
  }

  /** Resume the same saved rollout and original record converter after a durable cut. */
  async function readCodexSavedConversationChanges(context: Changes): Promise<ChangesPage> {
    const { reader, rollout } = await open(context)
    try { return await readNativeConversationChanges(reader, context, async (record, start, end) => {
      const projection = await projectSavedRecord(reader, rollout, { value: record, start, end })
      if (projection.pending && !('through' in context)) return undefined
      if (!projection.item) return null
      const value = await materializeSavedItem(reader, context, record, start, projection.item, rollout)
      return projection.sourceRecordEnd === undefined ? value : { ...value, sourceRecordEnd: projection.sourceRecordEnd }
    }, (record, start) => item(record, start, rollout, false)?.id ?? null, record =>
      rollout.paginated && !!completedFinal(record, context.source.nativeSessionId) || record.type === 'response_item' &&
      object(record.payload).type === 'message' && typeof object(record.payload).id === 'string' && !!object(record.payload).id) }
    finally { await reader.close() }
  }

  async function readCodexMessageCandidates(context: Context & { messageIds: readonly string[]; cursor: string }) {
    const { reader, rollout } = await open(context)
    return readMessageCandidates(reader, context, async entry => {
      // A model-context copy of the wire does not own the paginated utterance.
      const payload = object(entry.value.payload)
      if (rollout.paginated && !isCanonicalUser(entry.value, payload, object(payload.item), context.source.nativeSessionId, true)) return null
      const { item: converted } = await projectSavedRecord(reader, rollout, entry)
      return converted?.kind === 'user-message'
        ? materializeSavedItem(reader, context, entry.value, entry.start, converted, rollout) : null
    })
  }

  async function readCodexInputCandidates(context: Context & { clientCorrelation: string }) {
    const { reader, rollout } = await open(context)
    return readNativeInputCandidates(reader, context.clientCorrelation, async entry => {
      const payload = object(entry.value.payload), user = object(payload.item)
      if (!rollout.paginated && entry.value.type === 'event_msg' && payload.type === 'user_message' && payload.client_id === context.clientCorrelation) {
        const native = await legacyInputObservation(reader, entry, payload, context.source.nativeSessionId)
        if (native && 'userMessageRecordId' in native) {
          const observed = item(entry.value, entry.start, rollout)
          if (observed) {
            const candidate = { ...observed, turnId: native.turnId, conversation: { nativeInput: native } }
            return reader.materializeItem(candidate)
          }
        }
      }
      if (user.client_id !== context.clientCorrelation || !isCanonicalUser(entry.value, payload, user, context.source.nativeSessionId, rollout.paginated)) return null
      const { item: converted } = await projectSavedRecord(reader, rollout, entry)
      return converted?.kind === 'user-message' ? reader.materializeItem(converted) : null
    })
  }

  async function readCodexTurnTiming(context: NativeHistoryReaderContext<Context>,
    clock: (key: string) => { generationMs: number; engineMs?: number } | undefined) {
    if (!context.transcriptPath) throw new AgentMuxError('Turn timing requires a saved transcript.', 'AGENT_SESSION_HISTORY_UNSUPPORTED')
    const { reader, rollout } = await open(context)
    try {
      const { codexTurnTiming, timingMarkers } = await import('./turn-timing.js')
      const report = await codexTurnTiming(reader.recentBefore(timingMarkers, 32 * 1024 * 1024), rollout, context, clock)
      await reader.verifyUnchanged()
      return { ...report, truncated: report.truncated || reader.recentChangesClipped }
    } finally { await reader.close() }
  }

  return { readCodexTurnTiming, readCodexMessageCandidates, readCodexInputCandidates, readCodexSavedSessionHistoryPage, readCodexSavedSessionHistoryRecord, readCodexSavedConversationChanges }
}
