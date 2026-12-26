/** Only fetch native thumbnails. Neither credential nor redirect may follow an avatar URL. */
export async function feishuConversationAvatar(chat: Record<string, unknown>, id: string, current: () => Promise<void>, signal: AbortSignal) {
  if (chat.chat_id !== undefined && chat.chat_id !== id || typeof chat.avatar !== 'string') return
  const url = thumbnailUrl(chat.avatar)
  if (url) return await thumbnail(url, current, signal) ?? undefined
}

function thumbnailUrl(value: unknown) {
  if (typeof value !== 'string') return
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port ||
      !/\.(?:feishucdn\.com|larksuitecdn\.com|feishu\.cn|larksuite\.com|larkofficeimg\.com)$/u.test(url.hostname) ||
      !/^\/static-resource\/v1\/[\w+:.\-]{1,500}~?$/u.test(url.pathname)) return
  url.hash = ''
  url.search = 'image_size=96x96&quality=80&format=jpeg'
  return url
}

async function thumbnail(url: URL, current: () => Promise<void>, signal: AbortSignal) {
  await current()
  signal.throwIfAborted()
  const response = await fetch(url, { signal, redirect: 'error', credentials: 'omit' }).catch(() => undefined)
  if (!response) return
  if ([401,403,429].includes(response.status)) {
    await response.body?.cancel()
    return null
  }
  return download(response).catch(() => undefined)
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
  // Give the CDN its own window after account and directory checks. Let
  // completed images return when one download stalls, without aborting the caller.
  const photos = AbortSignal.any([signal, AbortSignal.timeout(6_000)])
  // Give each selected contact its first thumbnail before spending spare
  // requests on a different key. Variants can all refer to the same small image.
  let remaining = 8
  async function photo(avatar: Record<string, unknown> | undefined) {
    if (!avatar) return
    const tried = new Set<string>()
    for (const value of [avatar.avatar_72, avatar.avatar_240, avatar.avatar_640, avatar.avatar_origin]) {
      if (!remaining || tried.size === 2 || photos.aborted) return
      const url = thumbnailUrl(value)
      if (!url || tried.has(url.href)) continue
      tried.add(url.href)
      remaining--
      const image = await thumbnail(url, current, photos)
      if (image === null) return
      if (image) return image
    }
  }
  const profiles = await Promise.all(items.map(async row => {
    const senderId: unknown = row?.open_id
    if (typeof senderId !== 'string' || !pending.delete(senderId)) return
    const name = profileText(row.name)
    const alternateName = profileText(row.en_name)
    const jobTitle = profileText(row.job_title)
    const avatarDataUrl = skipAvatarFor?.includes(senderId) ? undefined : await photo(row.avatar).catch(() => undefined)
    if (name || alternateName || jobTitle || avatarDataUrl) return {
      senderId, ...(name && { name }), ...(alternateName && { alternateName }),
      ...(jobTitle && { jobTitle }), ...(avatarDataUrl && { avatarDataUrl })
    }
  }))
  return profiles.filter(profile => profile !== undefined)
}
