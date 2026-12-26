import { AgentMuxError, type ContextSignal, type ContextSource, type UserContextChannel } from '@agentmux/core'
import { accountIdFor, listAccounts } from './account-store.js'
import { feishuAccount, request, userIdentity } from './feishu.js'
import { commentPage, commentPosition } from './feishu-comments.js'
import { humanChannelDefinitions } from '../human-catalog.js'

const { id: adapterId, capabilities } = humanChannelDefinitions.larkDocument
const path = '/drive/v1/metas/batch_query?user_id_type=open_id'
function invalid(): never {
  throw new AgentMuxError('Check the document token, original account and Drive metadata permission. The last observation is retained.', 'FEISHU_DOCUMENT_UNCONFIRMED')
}

// The platform exposes only the last modification at second precision. A
// watermark acknowledges that observation, never a complete revision history.
function mark(source: ContextSource, from: number, comments?: ReturnType<typeof commentPosition>) {
  if (source.adapterId !== adapterId || !/^[a-zA-Z0-9_-]{1,256}$/u.test(source.channelId) ||
      !Number.isSafeInteger(from) || from < 0) invalid()
  return JSON.stringify([source.accountId, source.channelId, from, ...(comments ? [comments] : [])])
}

function resume(source: ContextSource, cursor: string | null) {
  if (cursor === null) return { from: 0 }
  let data: unknown
  try { data = JSON.parse(cursor) } catch { invalid() }
  if (!Array.isArray(data)) invalid()
  const comments = data.length > 3 ? commentPosition(data[3]) : undefined
  if (mark(source, data[2], comments) !== cursor) invalid()
  return { from: data[2] as number, comments }
}

async function observation(source: ContextSource, token: string, from: number, automation: boolean,
  signal?: AbortSignal) {
  const { accountId } = source
  const body = JSON.stringify({ request_docs: [{ doc_token: source.channelId, doc_type: 'docx' }] })
  const { metas, failed_list: failed } = await request(path, token, signal, { kind: 'metadata', body })
  if (failed !== undefined && (!Array.isArray(failed) || failed.length) || !Array.isArray(metas) || metas.length !== 1) invalid()
  const meta = metas[0]
  if (meta?.doc_type !== 'docx' || meta.doc_token !== source.channelId ||
      !accountIdFor(feishuAccount, meta.latest_modify_user) ||
      typeof meta.latest_modify_time !== 'string' || !/^[1-9]\d{0,10}$/u.test(meta.latest_modify_time)) invalid()
  const at = Number(meta.latest_modify_time) * 1000
  if (at > Date.now()) invalid()
  if (at < from) return
  const senderId: string = meta.latest_modify_user
  const event: ContextSignal = {
    id: 'change-' + meta.latest_modify_time, at, senderId, text: '', kind: 'document',
    ...(automation && senderId !== accountId && { automationEvent: 'document' })
  }
  return event
}

export function createFeishuDocumentChannel(directory?: string): UserContextChannel {
  return {
    adapterId, capabilities, automationEvents: ['document', 'document-mention'],
    async accounts() { return { ...await listAccounts(directory, feishuAccount), adapterId } },
    async account(signal, expected) { return (await userIdentity(directory, signal, expected)).accountId },
    openWindow(source, cursor, range) {
      if (range) invalid()
      const { from, comments } = resume(source, cursor)
      return mark(source, from, comments && { from: comments.from })
    },
    openLiveWindow: mark,
    async collect(source, cursor, assertCurrent, signal, options) {
      const { from, comments } = resume(source, cursor)
      mark(source, from)
      const mentions = options?.automation && options.automationEvents?.includes('document-mention')
      const target = options?.commentId
      if (target !== undefined && !mentions) invalid()
      const { token } = await userIdentity(directory, signal, source.accountId)
      const current = async () => {
        await assertCurrent()
        signal?.throwIfAborted()
      }
      const metadata = !mentions || !target && options?.automationEvents?.includes('document')
      let page: Awaited<ReturnType<typeof commentPage>> | undefined
      let warning: string | undefined
      if (mentions) {
        await current()
        try {
          page = await commentPage(source, comments ?? { from, ...(target && { target }) }, target,
            path => request(path, token, signal))
        } catch (error) {
          signal?.throwIfAborted()
          if (!metadata) throw error
          warning = 'Document comments unconfirmed. Check comment access. The original comment position is retained.'
        }
      }
      let update: ContextSignal | undefined
      if (metadata) {
        await current()
        try {
          update = await observation(source, token, from, options?.automation === true, signal)
        } catch (error) {
          signal?.throwIfAborted()
          if (!page) throw error
          warning = 'Document change unconfirmed. Check metadata access. The original change position is retained.'
        }
      }
      const position = mentions ? page?.position ?? comments ?? { from } : undefined
      const events = page?.events ?? []
      if (update) events.unshift(update)
      return { events, cursor: mark(source, update ? update.at + 1 : from, position), more: page?.more ?? false,
        ...(warning && { automationWarning: warning }) }
    }
  }
}
