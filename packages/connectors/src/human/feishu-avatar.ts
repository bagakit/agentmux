/** Only fetch native thumbnails. Neither credential nor redirect may follow an avatar URL. */
export async function feishuConversationAvatar(chat: Record<string, unknown>, id: string, current: () => Promise<void>, signal: AbortSignal) {
  if (chat.chat_id !== undefined && chat.chat_id !== id || typeof chat.avatar !== 'string') return
  return thumbnail(chat.avatar, current, signal)
}

async function thumbnail(value: string, current: () => Promise<void>, signal: AbortSignal) {
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port ||
      !/\.(?:feishucdn\.com|larksuitecdn\.com|feishu\.cn|larksuite\.com|larkofficeimg\.com)$/u.test(url.hostname) ||
      !/^\/static-resource\/v1\/[\w+:.\-]{1,500}~?$/u.test(url.pathname)) return
  url.hash = ''
  url.search = 'image_size=96x96&quality=80&format=jpeg'
  await current()
  const response = await fetch(url, { signal, redirect: 'error', credentials: 'omit' })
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
  return 'data:' + mime + ';base64,' + Buffer.concat(chunks).toString('base64')
}

function profileText(value: unknown) {
  return typeof value === 'string' && value.length <= 256 && !/\p{Cc}/u.test(value) && value.trim()
}

// User-authorized contact lookup. Accept only identities requested for this
// page. Contact details and original URLs never leave the adapter.
export const contactsPath = '/contact/v3/users/batch'
export async function feishuProfiles(senderIds: readonly string[], read: (ids: string[]) => Promise<Record<string, unknown>>,
  current: () => Promise<void>, signal: AbortSignal) {
  const ids = [...new Set(senderIds.filter(id => /^ou_[\w-]{1,128}$/u.test(id)))]
  if (!ids.length || ids.length > 8) return []
  const { items } = await read(ids)
  if (!Array.isArray(items) || items.length > ids.length) return []
  const pending = new Set(ids)
  // The single contact batch caps concurrent native thumbnail reads at eight.
  const profiles = await Promise.all(items.map(async row => {
    const senderId: unknown = row?.open_id
    if (typeof senderId !== 'string' || !pending.delete(senderId)) return
    const name = profileText(row.name)
    const alternateName = profileText(row.en_name)
    const jobTitle = profileText(row.job_title)
    const avatar = row.avatar?.avatar_72 || row.avatar?.avatar_240
    const avatarDataUrl = typeof avatar === 'string' && await thumbnail(avatar,current,signal).catch(() => undefined)
    if (name || alternateName || jobTitle || avatarDataUrl) return {
      senderId, ...(name && { name }), ...(alternateName && { alternateName }),
      ...(jobTitle && { jobTitle }), ...(avatarDataUrl && { avatarDataUrl })
    }
  }))
  return profiles.filter(profile => profile !== undefined)
}
