import type {
  NativeHistoryItem, NativeHistoryPart, NativeHistoryReadBudget, NativeHistoryReaderContext, NativeHistoryTarget,
  NativeHistoryText, NativeJsonlHistoryReader, NativeJsonlHistoryServices
} from '../jsonl-history-services.js'
import { createHash } from 'node:crypto'
import { antigravityTranscriptSource } from './transcript-source.js'

type HistoryTarget = Pick<NativeHistoryTarget, 'source'> & { transcriptPath?: string }
type HistoryContext = HistoryTarget & { limit: number; signal: AbortSignal; trackSupplementalRecords?: true }
type ChangesContext = HistoryContext & { snapshot?: 'scope' | 'range'; recover?: string; after?: string; through?: string;
  supplementalRecords?: Readonly<Record<string, string>> }
type PairedCut = { main?: string; supplement?: string | null }
const companionScanBytes = 16 * 1024 * 1024
const noCompanion = '~'
type AntigravityHistoryReader<Text, Item> = NativeJsonlHistoryReader<Text, Item> & {
  historyReplayCursor(): Promise<string>
  historyChangesCursor(): Promise<string>
  limitChanges(through: string): Promise<void>
  seekChanges(cursor?: string, tail?: boolean): Promise<void>
  readAt(start: number): ReturnType<NativeJsonlHistoryReader<Text, Item>['readPrevious']>
  recordDigest(record: { start: number; end: number }): Promise<string>
}

function encodeCompanionCursor(main: string, cut: string): string {
  return `agy2.${main}.${cut}`
}

export function antigravityNativeHistory<Text extends { length: number }, Context extends HistoryContext & { cursor?: string }, Item extends { id: string },
  Changes extends ChangesContext, ChangesPage extends { cursor: string; replayGroup?: string; items: Item[] }, Reader extends AntigravityHistoryReader<Text, Item>
>(services: Omit<NativeJsonlHistoryServices<Text, Context, Item>, 'NativeJsonlHistoryReader'> & {
  NativeJsonlHistoryReader: { open(context: NativeHistoryReaderContext<Context> | Changes, budget?: NativeHistoryReadBudget): Promise<Reader> }
  supplementalByteBudget: number
  readNativeConversationChanges(reader: Reader, context: Changes,
    convert: (record: Record<string, unknown>, start: number, end: number) => Promise<NativeHistoryItem<Text>>): Promise<ChangesPage>
  nativeTextHasSpeech(value: NativeHistoryText<Text>): boolean
  nativeTextTrim(value: NativeHistoryText<Text>): NativeHistoryText<Text>
  nativeTextBetween(value: NativeHistoryText<Text>, begin: string, end: string, signal: AbortSignal): Promise<NativeHistoryText<Text>>
}) {
  const { AgentMuxError, NativeJsonlHistoryReader, isNativeText, nativeJsonStringify, nativeTextConcat, nativeTextHasSpeech,
    nativeTextTrim, nativeTextBetween, readNativeConversationChanges, supplementalByteBudget } = services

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

  function fieldsMissing(compact: Record<string, unknown>, full?: Record<string, unknown>): boolean {
    return Array.isArray(compact.truncated_fields) && compact.truncated_fields.some(field => typeof field === 'string' && full?.[field] === undefined)
  }

  async function revisionToken(reader: Reader, start: number, end: number): Promise<string> {
    return `${start}.${await reader.recordDigest({ start, end })}`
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
      ...(kind === 'assistant-message' ? record.status === 'RUNNING' || Array.isArray(record.tool_calls) && record.tool_calls.length > 0
        ? { messagePhase: 'progress' as const }
        : record.status === 'DONE' ? { messagePhase: 'final' as const } : {} : {}),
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

    const cursor = context.cursor
    const originalCompanion = cursor?.startsWith('agy2.') ? (() => {
      const [, main, cut, extra] = cursor.split('.')
      if (!fullPath || !main || !cut || extra !== undefined || !/^[\w-]+$/u.test(main) ||
          cut !== noCompanion && !/^[\w-]+$/u.test(cut))
        throw new AgentMuxError('The original paired history cursor is malformed.', 'AGENT_SESSION_HISTORY_INVALID_CURSOR')
      return { main, cut }
    })() : undefined
    const primaryReader = await NativeJsonlHistoryReader.open(originalCompanion ? { ...context, cursor: originalCompanion.main } : context, budget)
    try {
      const main = await primaryReader.historyChangesCursor()
      await primaryReader.limitChanges(main)
      const rawEntries: Array<{ record: Record<string, unknown>; start: number; end: number }> = []
      const neededFullSteps = new Map<string, Record<string, unknown>[]>()

      while (rawEntries.length < context.limit) {
        const entry = await primaryReader.readPrevious()
        if (!entry) break
        const record = entry.value
        rawEntries.push({ record, start: entry.start, end: entry.end })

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
      let fullCut = originalCompanion?.cut

      if (fullPath && fullCut !== noCompanion && (needsFull || fullCut === undefined)) {
        // Explicitly strip outer cursor so compact cursor is never passed to fullReader
        const { cursor: _outerCursor, transcriptPath: _compactTranscript, limit, ...baseContext } = context
        const fullContext: NativeHistoryReaderContext<Context> = {
          ...baseContext,
          limit,
          transcriptPath: fullPath
        }

        let fullReader: Reader | undefined
        try {
          fullReader = await NativeJsonlHistoryReader.open(fullContext, budget)
          fullCut ??= await fullReader.historyChangesCursor()
          await fullReader.limitChanges(fullCut)
        } catch (error) {
          context.signal.throwIfAborted()
          await fullReader?.close()
          fullReader = undefined
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            if (originalCompanion) throw new AgentMuxError('The frozen Antigravity companion source is unavailable.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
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

            if (!fullBudgetExceeded) await fullReader.verifyUnchanged()
          } finally {
            await fullReader.close()
          }
        }
      }
      fullUnavailable ||= fullCut === noCompanion

      const fullState = {
        unavailable: fullUnavailable,
        budgetExceeded: fullBudgetExceeded
      }

      const items: NativeHistoryItem<Text>[] = []
      const supplementalRecords = new Map<string, string>()
      for (const { record, start, end } of rawEntries) {
        const full = resolvedFull.get(record)
        const item = await convert(record, start, context.source.nativeSessionId, full, fullState, context.signal)
        items.push(item)
        if (context.trackSupplementalRecords && fullPath && truncatedRecordKey(record) && fieldsMissing(record, full))
          supplementalRecords.set(item.id, await revisionToken(primaryReader, start, end))
      }

      // Reverse pagination retains the same companion presence and complete-line cut.
      const acceptedFullCut = fullPath ? fullCut ?? noCompanion : undefined
      const nextCursor = await primaryReader.nextCursor(), replay = await primaryReader.historyReplayCursor()

      return {
        source: context.source,
        items: await Promise.all(items.reverse().map(item => primaryReader.materializeItem(item))),
        nextCursor: nextCursor && acceptedFullCut !== undefined ? encodeCompanionCursor(nextCursor, acceptedFullCut) : nextCursor,
        changesCursor: acceptedFullCut === undefined ? main : `agy1.${main}.${acceptedFullCut}`,
        replayCursor: acceptedFullCut === undefined ? replay : encodeCompanionCursor(replay, acceptedFullCut),
        ...(supplementalRecords.size ? { supplementalRecords: Object.fromEntries(supplementalRecords) } : {})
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
    const { after, through } = context
    function compactCut(cursor: string | undefined): PairedCut {
      if (!companion || !cursor?.startsWith('agy1.')) return cursor === undefined ? {} : { main: cursor }
      const [, main, supplement, extra] = cursor.split('.')
      if (extra !== undefined || !main || !supplement || !/^[\w-]+$/u.test(main) ||
          supplement !== '~' && !/^[\w-]+$/u.test(supplement)) {
        throw new AgentMuxError('The original Antigravity paired cut is malformed.', 'AGENT_SESSION_HISTORY_INVALID_CURSOR')
      }
      return { main, supplement: supplement === '~' ? null : supplement }
    }
    const lower = compactCut(after), upper = compactCut(through)
    const primary = { ...context }
    if (lower.main !== undefined) primary.after = lower.main
    if (upper.main !== undefined) primary.through = upper.main
    let supplement = through === undefined ? lower.supplement : upper.supplement
    const reader = await NativeJsonlHistoryReader.open(primary)
    let fullReader: Reader | undefined
    try {
      const complete = new Map<string, Record<string, unknown>[]>()
      const fullState: { unavailable?: boolean; budgetExceeded?: boolean } = {}
      const searchBudget: NativeHistoryReadBudget = { bytesRead: 0, startedAt: Date.now(), maxBytes: companionScanBytes }
      let exhausted = false
      let supplementalUnconfirmed = false
      async function companionUnavailable(error: unknown) {
        context.signal.throwIfAborted()
        const missing = (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
        if (through !== undefined) {
          if (missing) throw new AgentMuxError('The original Antigravity companion file is unavailable.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
          throw error
        }
        await fullReader?.close()
        fullReader = undefined
        supplement = lower.supplement ?? null
        fullState.unavailable = true
        supplementalUnconfirmed ||= lower.supplement != null || !missing
      }
      async function openCompanion(path: string) {
        if (through !== undefined && upper.supplement === undefined) throw pairedCutUnavailable()
        if (through !== undefined && upper.supplement === null) {
          fullState.unavailable = true
          return
        }
        if (!fullState.unavailable && !fullReader) {
          try {
            const full = { ...context, transcriptPath: path }
            delete full.after
            delete full.through
            fullReader = await NativeJsonlHistoryReader.open(full, searchBudget)
            const cut = upper.supplement ?? await fullReader.historyChangesCursor()
            // A same-path replacement cannot repair records in an accepted view.
            if (lower.supplement && through === undefined) await fullReader.seekChanges(lower.supplement)
            else await fullReader.seekChanges()
            await fullReader.limitChanges(cut)
            supplement = cut
            // Pin the newline cut first. Boundary validation is separate from the lookup budget.
            searchBudget.bytesRead = 0
          } catch (error) {
            await companionUnavailable(error)
          }
        }
        return fullReader
      }
      async function companionRecord(path: string, key: string, compact: Record<string, unknown>) {
        const file = await openCompanion(path)
        if (!file) return
        const cached = complete.get(key)?.find(full => matchingFullVersion(compact, full))
        if (cached) return cached
        // One reverse scan serves the entire page, including out-of-order writes.
        while (!exhausted) {
          let entry: { value: Record<string, unknown> } | null
          try { entry = await file.readPrevious() }
          catch (error) {
            context.signal.throwIfAborted()
            if (error instanceof AgentMuxError && error.code === 'AGENT_SESSION_HISTORY_TOO_LARGE') {
              fullState.budgetExceeded = true
              exhausted = true
              break
            }
            await companionUnavailable(error)
            return
          }
          if (!entry) { exhausted = true; break }
          const id = fullRecordKey(entry.value)
          if (id === undefined) continue
          const versions = complete.get(id) ?? []
          versions.push(entry.value)
          complete.set(id, versions)
          if (id === key && matchingFullVersion(compact, entry.value)) return entry.value
        }
      }
      // Only the retained file owns append order and advances this cut.
      const supplementalRecords = new Map<string, string>()
      const page = await readNativeConversationChanges(reader, primary,
        async (record, start, end) => {
          const key = companion && truncatedRecordKey(record)
          const full = companion && key ? await companionRecord(companion, key, record) : undefined
          const item = await convert(record, start, context.source.nativeSessionId, full, key && full === undefined ? fullState : {}, context.signal)
          if (context.supplementalRecords && key && fieldsMissing(record, full))
            supplementalRecords.set(item.id, await revisionToken(reader, start, end))
          return item
        })
      const supplementalUpdates: Item[] = []
      let supplementalBytes = 0, moreSupplemental = false
      if (companion && context.supplementalRecords && Object.keys(context.supplementalRecords).length && lower.main) {
        let originalReader: Reader | undefined
        try {
          if (await openCompanion(companion)) {
            originalReader = await NativeJsonlHistoryReader.open(primary, { bytesRead: 0, startedAt: Date.now(), maxBytes: companionScanBytes })
            await originalReader.limitChanges(lower.main)
            for (const [id, token] of Object.entries(context.supplementalRecords)) {
              const [offset, digest] = token.split('.'), start = Number(offset)
              if (!offset || !Number.isSafeInteger(start) || !digest) continue
              const original = await originalReader.readAt(start), key = original && truncatedRecordKey(original.value)
              if (!original || !key || await originalReader.recordDigest(original) !== digest) continue
              const full = await companionRecord(companion, key, original.value)
              if (!full || fieldsMissing(original.value, full)) continue
              const item = await originalReader.materializeItem(await convert(original.value, start, context.source.nativeSessionId, full, {}, context.signal))
              if (item.id !== id) continue
              const bytes = Buffer.byteLength(JSON.stringify(item)) + 1
              if (bytes > supplementalByteBudget) continue
              if (supplementalBytes + bytes > supplementalByteBudget) { moreSupplemental = true; break }
              supplementalUpdates.push(item)
              supplementalBytes += bytes
            }
          }
        } catch (error) {
          await companionUnavailable(error)
        } finally { await originalReader?.close() }
      }
      delete searchBudget.maxBytes
      await reader.verifyUnchanged()
      try { await fullReader?.verifyUnchanged() }
      catch (error) { await companionUnavailable(error) }
      if (fullState.unavailable) {
        supplementalUpdates.length = 0
        moreSupplemental = false
      }
      if (supplement === undefined) return page
      const encoded = supplement ?? '~'
      const candidates = page.items.flatMap(item => {
        const token = supplementalRecords.get(item.id)
        return token ? [[item.id, token] as const] : []
      })
      return { ...page, ...(moreSupplemental ? { more: true } : {}), cursor: `agy1.${page.cursor}.${encoded}`, replayGroup: createHash('sha256').update(encoded).digest('base64url'),
        ...(candidates.length ? { supplementalRecords: Object.fromEntries(candidates) } : {}),
        ...(supplementalUpdates.length ? { supplementalUpdates } : {}),
        ...(supplementalUnconfirmed ? { supplementalUnconfirmed: true as const } : {}) }
    } finally {
      try { await fullReader?.close() }
      finally { await reader.close() }
    }
  }

  return { readAntigravitySessionHistoryPage, readAntigravityConversationChanges }
}
