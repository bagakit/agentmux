import { useId, useState } from 'react'
import type { ClientUiPlatform } from '@agentmux/client-ui/platform'
import { parseConnectionLinkUrl, type ConnectionOffer } from '@agentmux/relay/offer'

/** Consume the original URL verbatim. Never rebase its implicit endpoint onto this page. */
export function gatewayLink(text: string): ConnectionOffer | null {
  try {
    const url = new URL(text.trim())
    if (url.protocol !== 'https:' || url.username || url.password || url.search) return null
    const link = parseConnectionLinkUrl(url.href)
    return link?.kind === 'offer' && link.offer.relay.useTls ? link.offer : null
  } catch { return null }
}

export function MobileGatewayAccess({ platform, readKey, onConnect, onRetryAfterApproval, endpoint, unpaired, pending }: {
  platform?: Pick<ClientUiPlatform, 'copyText'>; readKey?(): Promise<string>
  onConnect?(offer: ConnectionOffer): void; onRetryAfterApproval?(): void; endpoint?: string; unpaired: boolean; pending: boolean
}) {
  const [link, setLink] = useState('')
  const [key, setKey] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const target = gatewayLink(link)
  const hintId = useId()
  const showLinkHelp = unpaired && !pending && !link.trim()
  async function reveal() {
    if (busy) return
    setBusy(true); setNotice('')
    try {
      const value = await (readKey ?? (await import('./gateway-key')).readPublicKey)()
      setKey(value)
      const copied = platform ? await platform.copyText(value, () => {})
        : await navigator.clipboard?.writeText(value).then(() => true, () => false)
      setNotice(copied ? '已复制访问公钥。' : '复制未成功，可长按下方公钥复制。')
    } catch (error) { setNotice(error instanceof Error ? error.message : '暂时无法读取设备公钥。') }
    finally { setBusy(false) }
  }
  // A draft may name another gateway. While retrying, only show the active endpoint.
  const form = onConnect && !(pending && endpoint) && <form onSubmit={event => {
    event.preventDefault()
    if (target && !pending) onConnect(target)
  }}>
    <label>网关链接
      <input type="url" inputMode="url" aria-describedby={showLinkHelp ? hintId : undefined}
        readOnly={pending} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
        placeholder="粘贴完整的 HTTPS 访问链接" value={link} onChange={event => setLink(event.target.value)} />
    </label>
    {showLinkHelp && <p id={hintId}>有网关二维码可直接扫码。也可以从 Mac 的 Mesh 设置复制完整访问链接，保留 # 后的内容。</p>}
    {target ? <p>通过 <bdi>{target.relay.endpoint}</bdi> 连接</p>
      : link.trim() ? <p role="alert">请从 Mesh 复制完整的 HTTPS 访问链接，保留 # 后的内容。</p> : null}
    <button className="mobile-primary" type="submit" disabled={pending || !target}>{pending ? '正在连接…' : '连接 Mac'}</button>
  </form>
  return <section className="mobile-gateway" aria-label="网关连接">
    {!onRetryAfterApproval && form}
    {onRetryAfterApproval
      ? <p>在原 Mac 的 Mesh 设置中核对并添加这台手机的公钥，保存后回来重连。</p>
      : <p>首次使用时，请在原 Mac 的 Mesh 设置中允许这台设备的访问公钥。{endpoint && !onConnect ? '已授权后可重新连接。' : ''}</p>}
    <button type="button" className={onRetryAfterApproval ? 'mobile-primary' : 'mobile-secondary'} disabled={busy} onClick={() => void reveal()}>{busy ? '正在读取公钥…' : '复制访问公钥'}</button>
    <div role="status">{notice}</div>
    {key && <code dir="ltr">{key}</code>}
    {onRetryAfterApproval && <button type="button" className="mobile-secondary" onClick={onRetryAfterApproval}>授权后重新连接</button>}
    {onRetryAfterApproval && form && <details><summary>更换链接</summary>{form}</details>}
  </section>
}
