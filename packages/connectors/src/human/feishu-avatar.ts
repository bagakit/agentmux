/** Only fetch native chat thumbnails. Neither credential nor redirect may follow an avatar URL. */
export async function feishuConversationAvatar(chat: Record<string, unknown>, id: string, current: () => Promise<void>, signal: AbortSignal) {
  if (chat.chat_id !== undefined && chat.chat_id !== id || typeof chat.avatar !== 'string') return
  const url = URL.parse(chat.avatar)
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
