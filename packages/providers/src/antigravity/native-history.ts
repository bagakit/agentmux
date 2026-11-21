import type {
  NativeHistoryItem, NativeHistoryPart, NativeHistoryReadBudget, NativeHistoryReaderContext, NativeHistoryTarget,
  NativeHistoryText, NativeJsonlHistoryReader, NativeJsonlHistoryServices
} from '../jsonl-history-services.js'
import { antigravityTranscriptSource } from './transcript-source.js'

type HistoryTarget = Pick<NativeHistoryTarget, 'source'> & { transcriptPath?: string }
type HistoryContext = HistoryTarget & { limit: number; signal: AbortSignal }
type ChangesContext = HistoryContext & { snapshot?: 'scope' | 'range'; recover?: string; through?: string }
type AntigravityHistoryReader<Text, Item> = NativeJsonlHistoryReader<Text, Item> & {
  historyChangesCursor(): Promise<string>
}

export function antigravityNativeHistory<Text extends { length: number }, Context extends HistoryContext & { cursor?: string }, Item,
  Changes extends ChangesContext, ChangesPage, Reader extends AntigravityHistoryReader<Text, Item>
>(services: Omit<NativeJsonlHistoryServices<Text, Context, Item>, 'NativeJsonlHistoryReader'> & {
  NativeJsonlHistoryReader: { open(context: NativeHistoryReaderContext<Context> | Changes, budget?: NativeHistoryReadBudget): Promise<Reader> }
  readNativeConversationChanges(reader: Reader, context: Changes,
    convert: (record: Record<string, unknown>, start: number) => Promise<NativeHistoryItem<Text>>): Promise<ChangesPage>
  nativeTextHasSpeech(value: NativeHistoryText<Text>): boolean
  nativeTextTrim(value: NativeHistoryText<Text>): NativeHistoryText<Text>
  nativeTextBetween(value: NativeHistoryText<Text>, begin: string, end: string, signal: AbortSignal): Promise<NativeHistoryText<Text>>
}) {
  const { AgentMuxError, NativeJsonlHistoryReader, isNativeText, nativeJsonStringify, nativeTextConcat, nativeTextHasSpeech,
    nativeTextTrim, nativeTextBetween, readNativeConversationChanges } = services

  function fullRecordKey(record: Record<string, unknown>): string | undefined {
    if (!Number.isSafeInteger(record.step_index)) return
    return JSON.stringify([record.step_index, record.source, record.type])
  }

  function matchingFullVersion(compact: Record<string, unknown>, full: Record<string, unknown>): boolean {
    // Older full rows may omit version fields. Compare fields the two rows actually report.
    return ['created_at', 'id', 'status'].every(field =>
      compact[field] === undefined || full[field] === undefined || compact[field] === full[field])
  }

  function truncatedRecordKey(record: Record<string, unknown>): string | undefined {
    return Array.isArray(record.truncated_fields) && record.truncated_fields.some(field => typeof field === 'string')
      ? fullRecordKey(record) : undefined
  }

  async function extractAntigravityUserRequest(content: NativeHistoryText<Text>, signal: AbortSignal): Promise<NativeHistoryText<Text>> {
    return nativeTextTrim(await nativeTextBetween(content, '<USER_REQUEST>', '</USER_REQUEST>', signal))
  }

  async function parseRecordParts(
    record: Record<string, unknown>,
    fullRecord: Record<string, unknown> | undefined,
    fullState: { unavailable?: boolean; budgetExceeded?: boolean },
    signal: AbortSignal
  ): Promise<{
    kind: NativeHistoryItem<Text>['kind']
    title?: string
    contentParts: NativeHistoryPart<Text>[]
  }> {
    const source = typeof record.source === 'string' ? record.source : ''
    const type = typeof record.type === 'string' ? record.type : ''

    const truncatedFields = Array.isArray(record.truncated_fields)
      ? (record.truncated_fields as unknown[]).filter((f): f is string => typeof f === 'string')
      : []

    const unrecoveredFields: string[] = []
    const effectiveRecord: Record<string, unknown> = { ...record }

    for (const field of truncatedFields) {
      if (fullRecord && fullRecord[field] !== undefined) {
        effectiveRecord[field] = fullRecord[field]
      } else {
        unrecoveredFields.push(field)
      }
    }

    const content = effectiveRecord.content
    const thinking = effectiveRecord.thinking
    const toolCalls = effectiveRecord.tool_calls
    const media = effectiveRecord.media

    const omissionNotice = (): NativeHistoryPart<Text> | null => {
      if (unrecoveredFields.length === 0) return null
      const reason = fullState.budgetExceeded
        ? 'full transcript budget exceeded'
        : fullState.unavailable
          ? 'full transcript unavailable'
          : 'truncated fields'
      return {
        kind: 'text',
        text: `[Antigravity ${reason}: omitted fields ${unrecoveredFields.join(', ')}]`
      }
    }

    // 1. User message (source USER_EXPLICIT and type USER_INPUT per agy specification)
    if (source === 'USER_EXPLICIT' && type === 'USER_INPUT') {
      const parts: NativeHistoryPart<Text>[] = []
      const text = isNativeText(content)
        ? await extractAntigravityUserRequest(content, signal)
        : nativeJsonStringify(content ?? '')
      if (text.length) {
        parts.push({ kind: 'text', text })
      }

      if (Array.isArray(media)) {
        for (const item of media) {
          if (item && typeof item === 'object' && isNativeText((item as { uri?: unknown }).uri)) {
            const uri = (item as { uri: NativeHistoryText<Text> }).uri
            const mimeType = typeof (item as { mime_type?: unknown }).mime_type === 'string'
              ? (item as { mime_type: string }).mime_type
              : ''
            const resourceType = mimeType.startsWith('image/')
              ? 'image'
              : mimeType.startsWith('audio/')
                ? 'audio'
                : 'file'
            parts.push({ kind: 'resource', resourceType, reference: uri })
          }
        }
      }

      const notice = omissionNotice()
      if (notice) {
        parts.push(notice)
      }

      return {
        kind: 'user-message',
        contentParts: parts.length > 0 ? parts : [{ kind: 'text', text: '' }]
      }
    }

    // 2. MODEL / PLANNER_RESPONSE
    if (source === 'MODEL' && type === 'PLANNER_RESPONSE') {
      const parts: NativeHistoryPart<Text>[] = []
      const hasAssistantText = isNativeText(content) && nativeTextHasSpeech(content)

      // Source order per embedded specification: thinking -> content -> tool_calls -> media
      if (isNativeText(thinking) && nativeTextHasSpeech(thinking)) {
        parts.push({ kind: 'reasoning', text: thinking })
      }

      if (hasAssistantText) {
        parts.push({ kind: 'text', text: content })
      }

      if (Array.isArray(toolCalls)) {
        for (const call of toolCalls) {
          if (call && typeof call === 'object') {
            const callObj = call as Record<string, unknown>
            if (typeof callObj.name === 'string' && callObj.name.length > 0) {
              const name = callObj.name
              const args = callObj.args !== undefined
                ? (isNativeText(callObj.args) ? callObj.args : nativeJsonStringify(callObj.args))
                : ''
              const callId = typeof callObj.id === 'string' && callObj.id.length > 0
                ? callObj.id
                : undefined

              parts.push({
                kind: 'tool-call',
                name,
                input: args,
                ...(callId !== undefined ? { callId } : {})
              })
            }
          }
        }
      }

      if (Array.isArray(media)) {
        for (const item of media) {
          if (item && typeof item === 'object' && isNativeText((item as { uri?: unknown }).uri)) {
            const uri = (item as { uri: NativeHistoryText<Text> }).uri
            const mimeType = typeof (item as { mime_type?: unknown }).mime_type === 'string'
              ? (item as { mime_type: string }).mime_type
              : ''
            const resourceType = mimeType.startsWith('image/')
              ? 'image'
              : mimeType.startsWith('audio/')
                ? 'audio'
                : 'file'
            parts.push({ kind: 'resource', resourceType, reference: uri })
          }
        }
      }

      // A1: status === 'ERROR' preservation
      if (effectiveRecord.status === 'ERROR') {
        const errorMsg = isNativeText(effectiveRecord.error) && nativeTextHasSpeech(effectiveRecord.error)
          ? nativeTextConcat('[Antigravity error: ', nativeTextTrim(effectiveRecord.error), ']')
          : '[Antigravity status: ERROR]'
        parts.push({ kind: 'text', text: errorMsg })
      }

      const notice = omissionNotice()
      if (notice) {
        parts.push(notice)
      }

      // Genuine assistant text keeps speaker ('assistant-message'); pure thinking/tools remain 'activity'
      const kind = hasAssistantText ? 'assistant-message' : 'activity'
      return {
        kind,
        ...(kind === 'activity' ? { title: 'Antigravity PLANNER_RESPONSE' } : {}),
        contentParts: (parts.length > 0 ? parts : [{ kind: 'text' as const, text: '' }]).map(part => ({ ...part, contentEligibility: 'public' as const }))
      }
    }

    // 3. Other steps remain activity preserving raw content
    const title = type ? `Antigravity ${type}` : source ? `Antigravity ${source}` : 'Antigravity activity'
    const parts: NativeHistoryPart<Text>[] = []

    const text = isNativeText(content) ? content : nativeJsonStringify(effectiveRecord, null, 2)
    parts.push({ kind: 'text', text })

    if (effectiveRecord.status === 'ERROR') {
      const errorMsg = isNativeText(effectiveRecord.error) && nativeTextHasSpeech(effectiveRecord.error)
        ? nativeTextConcat('[Antigravity error: ', nativeTextTrim(effectiveRecord.error), ']')
        : '[Antigravity status: ERROR]'
      parts.push({ kind: 'text', text: errorMsg })
    }

    const notice = omissionNotice()
    if (notice) {
      parts.push(notice)
    }

    return {
      kind: 'activity',
      title,
      contentParts: parts
    }
  }

  async function convert(
    record: Record<string, unknown>,
    start: number,
    nativeSessionId: string,
    fullRecord: Record<string, unknown> | undefined,
    fullState: { unavailable?: boolean; budgetExceeded?: boolean },
    signal: AbortSignal
  ): Promise<NativeHistoryItem<Text>> {
    const { kind, title, contentParts } = await parseRecordParts(record, fullRecord, fullState, signal)
    const id = typeof record.id === 'string' && record.id
      ? record.id
      : record.step_index !== undefined
        ? `${nativeSessionId}:${record.step_index}`
        : `antigravity-record:${start}`

    const time = typeof record.created_at === 'string' ? Date.parse(record.created_at) : NaN
    const startedAt = Number.isSafeInteger(time) && time >= 0 ? time : undefined

    return {
      id,
      kind,
      contentParts,
      ...(title ? { title } : {}),
      ...(startedAt !== undefined ? { startedAt } : {})
    }
  }

  async function readAntigravitySessionHistoryPage(
    context: Context
  ) {
    const budget: NativeHistoryReadBudget = { bytesRead: 0, startedAt: Date.now() }
    const { companion: fullPath } = antigravityTranscriptSource(context, AgentMuxError)

    const primaryReader = await NativeJsonlHistoryReader.open(context, budget)
    try {
      const rawEntries: Array<{ record: Record<string, unknown>; start: number }> = []
      const neededFullSteps = new Map<string, Record<string, unknown>[]>()

      while (rawEntries.length < context.limit) {
        const entry = await primaryReader.readPrevious()
        if (!entry) break
        const record = entry.value
        rawEntries.push({ record, start: entry.start })

        const key = fullPath && truncatedRecordKey(record)
        if (key) {
          const versions = neededFullSteps.get(key) ?? []
          versions.push(record)
          neededFullSteps.set(key, versions)
        }
      }

      const needsFull = neededFullSteps.size > 0
      const resolvedFull = new Map<Record<string, unknown>, Record<string, unknown>>()
      let fullUnavailable = false
      let fullBudgetExceeded = false
      let nextFullCursor: string | null | undefined

      if (fullPath && needsFull) {
        const fullCursor = primaryReader.continuation

        // Explicitly strip outer cursor so compact cursor is never passed to fullReader
        const { cursor: _outerCursor, transcriptPath: _compactTranscript, limit, ...baseContext } = context
        const fullContext: NativeHistoryReaderContext<Context> = {
          ...baseContext,
          limit,
          transcriptPath: fullPath,
          ...(fullCursor ? { cursor: fullCursor } : {})
        }

        let fullReader: NativeJsonlHistoryReader<Text, Item> | undefined
        try {
          fullReader = await NativeJsonlHistoryReader.open(fullContext, budget)
        } catch (error) {
          context.signal.throwIfAborted()
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            fullUnavailable = true
          } else if (error instanceof AgentMuxError && error.code === 'AGENT_SESSION_HISTORY_TOO_LARGE') {
            fullBudgetExceeded = true
          } else {
            throw error
          }
        }

        if (fullReader) {
          try {
            while (neededFullSteps.size) {
              let fullEntry: { value: Record<string, unknown>; start: number } | null
              try {
                fullEntry = await fullReader.readPrevious()
              } catch (readError) {
                context.signal.throwIfAborted()
                if (readError instanceof AgentMuxError && readError.code === 'AGENT_SESSION_HISTORY_TOO_LARGE') {
                  fullBudgetExceeded = true
                  break
                }
                throw readError
              }
              if (!fullEntry) break

              const key = fullRecordKey(fullEntry.value)
              if (key === undefined) continue
              const versions = neededFullSteps.get(key)
              if (!versions) continue
              const full = fullEntry.value
              const matches = versions.filter(record => matchingFullVersion(record, full))
              const [match] = matches
              if (matches.length !== 1 || !match || resolvedFull.has(match)) continue
              resolvedFull.set(match, full)
              if (versions.every(record => resolvedFull.has(record))) neededFullSteps.delete(key)
            }

            if (!fullBudgetExceeded) {
              try {
                nextFullCursor = await fullReader.nextCursor()
              } catch (cursorError) {
                context.signal.throwIfAborted()
                if (cursorError instanceof AgentMuxError && cursorError.code === 'AGENT_SESSION_HISTORY_TOO_LARGE') {
                  fullBudgetExceeded = true
                } else {
                  throw cursorError
                }
              }
            }
          } finally {
            await fullReader.close()
          }
        }
      }

      const fullState = {
        unavailable: fullUnavailable,
        budgetExceeded: fullBudgetExceeded
      }

      const items: NativeHistoryItem<Text>[] = []
      for (const { record, start } of rawEntries) {
        items.push(await convert(record, start, context.source.nativeSessionId, resolvedFull.get(record), fullState, context.signal))
      }

      let continuationToSave = primaryReader.continuation
      if (needsFull) {
        if (fullBudgetExceeded) {
          continuationToSave = undefined
        } else if (nextFullCursor !== undefined) {
          continuationToSave = nextFullCursor ?? undefined
        }
      }

      const nextCursor = await primaryReader.nextCursor(continuationToSave)

      return {
        source: context.source,
        items: await Promise.all(items.reverse().map(item => primaryReader.materializeItem(item))),
        nextCursor,
        changesCursor: await primaryReader.historyChangesCursor()
      }
    } finally {
      await primaryReader.close()
    }
  }

  async function readAntigravityConversationChanges(context: Changes): Promise<ChangesPage> {
    const { companion } = antigravityTranscriptSource(context, AgentMuxError)
    const pairedCutUnavailable = () => new AgentMuxError(
      'This Antigravity read needs an exact cut of both transcript files. The original reading window remains available.',
      'AGENT_CONVERSATION_CHANGES_UNSUPPORTED'
    )
    if (companion && (context.snapshot || context.recover)) throw pairedCutUnavailable()
    const reader = await NativeJsonlHistoryReader.open(context)
    try {
      const complete = new Map<string, Record<string, unknown>[]>()
      const fullState: { unavailable?: boolean; budgetExceeded?: boolean } = {}
      const searchBudget: NativeHistoryReadBudget = { bytesRead: 0, startedAt: Date.now() }
      let fullReader: Reader | undefined
      let searched = false
      async function companionRecord(path: string, key: string, compact: Record<string, unknown>) {
        if (!searched) {
          searched = true
          try {
            fullReader = await NativeJsonlHistoryReader.open({ ...context, transcriptPath: path }, searchBudget)
            // This lookup stays with the related tail. Distant or delayed fields
            // keep their omission marker and can still be read via history.
            while (searchBudget.bytesRead < 16 * 1024 * 1024) {
              const entry = await fullReader.readPrevious()
              if (!entry) break
              const id = fullRecordKey(entry.value)
              if (id) {
                const versions = complete.get(id) ?? []
                versions.push(entry.value)
                complete.set(id, versions)
              }
              if (id === key && matchingFullVersion(compact, entry.value)) break
            }
            fullState.budgetExceeded = searchBudget.bytesRead >= 16 * 1024 * 1024
            await fullReader.verifyUnchanged()
          } catch (error) {
            context.signal.throwIfAborted()
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') fullState.unavailable = true
            else throw error
          } finally {
            await fullReader?.close()
          }
        }
        return complete.get(key)?.find(full => matchingFullVersion(compact, full))
      }
      // Only the retained file owns append order and advances this cut.
      return await readNativeConversationChanges(reader, context,
        async (record, start) => {
          const key = companion && truncatedRecordKey(record)
          if (key && context.through) throw pairedCutUnavailable()
          const full = key && companion ? await companionRecord(companion, key, record) : undefined
          return await convert(record, start, context.source.nativeSessionId, full, fullState, context.signal)
        })
    } finally { await reader.close() }
  }

  return { readAntigravitySessionHistoryPage, readAntigravityConversationChanges }
}
