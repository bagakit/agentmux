import { addAbortListener } from 'node:events'
import type { UserContextChannel } from '@agentmux/core'
import { isConversationName } from '@agentmux/core/context-discovery'

// Keep both channel methods on one authenticated conversation read. The native
// chat name is independent of a missing, unusable, or rate-limited CDN image.
export function feishuChatProfile(read: (...args: Parameters<NonNullable<UserContextChannel['conversationAvatar']>>) =>
  Promise<Record<string, unknown>>): Required<Pick<UserContextChannel,'conversationAvatar'|'conversationProfile'>> {
  const conversationProfile: NonNullable<UserContextChannel['conversationProfile']> = async (source, current, signal, options) => {
    const id = source.channelId
    const chat = await read({ ...source }, current, signal)
    if (chat.chat_id !== undefined && chat.chat_id !== id) return
    const displayName = isConversationName(chat.name) && chat.name.trim() !== id && chat.name.trim()
    const avatarDataUrl = !options?.skipAvatar && await feishuConversationAvatar(chat, id, current, signal)
    if (displayName || avatarDataUrl) return { ...(displayName && {displayName}), ...(avatarDataUrl && {avatarDataUrl}) }
    return undefined
  }
  return { conversationProfile, async conversationAvatar(...args) { return (await conversationProfile(...args))?.avatarDataUrl } }
}

/** Only fetch native thumbnails. Neither credential nor redirect may follow an avatar URL. */
export async function feishuConversationAvatar(chat: Record<string, unknown>, id: string, current: () => Promise<void>, signal: AbortSignal) {
  if (chat.chat_id !== undefined && chat.chat_id !== id || typeof chat.avatar !== 'string') return
  const url = thumbnailUrl(chat.avatar)
  if (url) return (await thumbnail(url, current, signal)).image
}

function thumbnailUrl(value: unknown) {
  if (typeof value !== 'string') return
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) return
  if (!/\.(?:feishucdn\.com|larksuitecdn\.com|feishu\.cn|larksuite\.com|larkoffice\.com|larkofficeimg\.com)$/u.test(url.hostname) &&
      !/^[sp]\d+-imfile(?:-[a-z]+)?\.pstatp\.com$/u.test(url.hostname)) return
  // Some native keys encode e.g. ':' or '+'. Verify one decoded segment
  // without accepting escaped path separators or forwarding signed queries.
  const key = /^\/static-resource\/v1\/([^/~]{1,1500})~?$/u.exec(url.pathname)?.[1]
  if (!key) return
  try {
    if (!/^[\w+:.\-]{1,500}$/u.test(decodeURIComponent(key))) return
  } catch { return }
  url.hash = ''
  url.search = 'image_size=96x96&quality=80&format=jpeg'
  return url
}

type Thumbnail = { image?: string | undefined; blocked?: true; unavailable?: true }
async function thumbnail(url: URL, current: () => Promise<void>, signal: AbortSignal): Promise<Thumbnail> {
  await current()
  signal.throwIfAborted()
  const response = await fetch(url, { signal, redirect: 'error', credentials: 'omit' }).catch(() => undefined)
  if (!response) return { unavailable:true }
  if ([401,403,429].includes(response.status)) {
    await response.body?.cancel()
    return { blocked:true }
  }
  if (response.status === 408 || response.status >= 500) {
    await response.body?.cancel()
    return { unavailable:true }
  }
  try { return { image:await download(response) } }
  catch { return { unavailable:true } }
}

async function download(response: Response) {
  const mime = response.headers.get('content-type')?.split(';')[0]?.trim()
  if (!response.ok || !response.body || mime !== 'image/png' && mime !== 'image/jpeg') {
    await response.body?.cancel()
    return
  }
  let size = 0
  const chunks: Uint8Array[] = []
  for await (const chunk of response.body) {
    if ((size += chunk.byteLength) > 12_000) return
    chunks.push(chunk)
  }
  if (!size) return
  return 'data:' + mime + ';base64,' + Buffer.concat(chunks).toString('base64')
}

function profileText(value: unknown) {
  return typeof value === 'string' && value.length <= 256 && !/\p{Cc}/u.test(value) && value.trim()
}

type Profile = Awaited<ReturnType<NonNullable<UserContextChannel['senderProfiles']>>>[number]
type Photo = { profile: Profile; url: URL; alternate?: URL }

// Variants can be the same CDN object once resized and stripped of query data.
function enqueue(queue: Photo[], profile: Profile, avatar?: Record<string, unknown>) {
  if (!avatar) return
  let first: URL | undefined
  for (const value of [avatar.avatar_72, avatar.avatar_240, avatar.avatar_640, avatar.avatar_origin]) {
    const url = thumbnailUrl(value)
    if (!url) continue
    if (!first) first = url
    else if (url.href !== first.href) {
      queue.push({profile, url:first, alternate:url})
      return
    }
  }
  if (first) queue.push({profile, url:first})
}

async function loadPhotos(queue: Photo[], current: () => Promise<void>, signal: AbortSignal) {
  if (!queue.length || signal.aborted) return
  const photos = AbortSignal.any([signal, AbortSignal.timeout(6_000)])
  const waiting = new Set(queue.map(job => job.profile))
  let remaining = 8
  async function worker() {
    while (remaining && !photos.aborted) {
      const job = queue.shift()
      if (!job) return
      remaining--
      const result = await thumbnail(job.url, current, photos).catch((): Thumbnail => ({ blocked:true }))
      if (photos.aborted) return
      waiting.delete(job.profile)
      if (result.image) {
        job.profile.avatarDataUrl = result.image
        delete job.profile.avatarUnavailable
      } else if (result.unavailable) job.profile.avatarUnavailable = true
      // Every author's first key is already ahead of this optional retry.
      if (!result.image && !result.blocked && job.alternate) queue.push({profile:job.profile, url:job.alternate})
    }
  }
  // A hung identity check or transport must not withhold completed profiles.
  let abort: Disposable | undefined
  const stopped = new Promise<void>(resolve => { abort = addAbortListener(photos, () => resolve()) })
  try { await Promise.race([Promise.all([worker(), worker()]), stopped]) }
  finally { abort?.[Symbol.dispose]() }
  for (const profile of waiting) profile.avatarUnavailable = true
}

// User-authorized contact lookup. Accept only identities requested for this
// page. Contact details and original URLs never leave the adapter.
export const contactsPath = '/contact/v3/users/batch'
export async function feishuProfiles(senderIds: readonly string[], read: (ids: string[]) => Promise<Record<string, unknown>>,
  current: () => Promise<void>, signal: AbortSignal, skipAvatarFor?: readonly string[]) {
  const ids = [...new Set(senderIds.filter(id => /^ou_[\w-]{1,128}$/u.test(id)))]
  if (!ids.length || ids.length > 8) return []
  const { items } = await read(ids)
  if (!Array.isArray(items) || items.length > ids.length) return []
  const pending = new Set(ids)
  const profiles: Profile[] = []
  const queue: Photo[] = []
  for (const row of items) {
    const senderId: unknown = row?.open_id
    if (typeof senderId !== 'string' || !pending.delete(senderId)) continue
    const name = profileText(row.name)
    const alternateName = profileText(row.en_name)
    const jobTitle = profileText(row.job_title)
    const profile = { senderId, ...(name && { name }), ...(alternateName && { alternateName }), ...(jobTitle && { jobTitle }) }
    profiles.push(profile)
    if (!skipAvatarFor?.includes(senderId)) enqueue(queue, profile, row.avatar)
  }
  await loadPhotos(queue, current, signal)
  return profiles.filter(row => row.name || row.alternateName || row.jobTitle || row.avatarDataUrl || row.avatarUnavailable)
}
