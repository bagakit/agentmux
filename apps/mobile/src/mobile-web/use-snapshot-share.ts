import { useEffect, useMemo, useRef, useState } from 'react'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import type { MobileSnapshotReceipt } from '@agentmux/core/mobile-web'
import { parseMobileSnapshotReceipt, parseMobileSnapshotWithdrawal } from '@agentmux/core/mobile-web-codec'
import { useMobileWebUpdateSafetyOwner } from './update-safety'
import type { MobileWebPageIdentity } from './page-identity'

type Client = Pick<AgentMuxHostedClient, 'forwardRpc'>
type Share =
  | { phase: 'sharing' | 'withdrawing' | 'unknown'; shareId: string }
  | { phase: 'shared'; receipt: MobileSnapshotReceipt; deadline: number }
  | { phase: 'withdrawn' | 'not-retained' | 'expired' | 'unavailable' }

/** Keep only a receipt across sheet visits. No pixels, codes or retries in the durable workface. */
export function useSnapshotShare(client: Client | null, page?: MobileWebPageIdentity, scope?: string) {
  // A transport can be replaced without changing the authenticated device or host.
  // Without a proven binding, never carry a receipt across client instances.
  const binding = scope ?? client
  const owner = useMemo(() => ({ binding, page }), [binding, page])
  const [state, setState] = useState<{ owner: typeof owner; share: Share }>()
  const matches = (target: typeof owner | null) => target?.binding === binding && target?.page === page
  const share = state && matches(state.owner) ? state.share : undefined
  const active = useRef<typeof owner | null>(null)
  const pending = share?.phase === 'shared' || share?.phase === 'sharing' || share?.phase === 'withdrawing' || share?.phase === 'unknown'
  useMobileWebUpdateSafetyOwner(() => pending || matches(active.current)
    ? '截图仍在分享或结果未确认，请在提醒与诊断中核对或撤回，再更新网页。' : null)
  useEffect(() => {
    if (share?.phase !== 'shared') return
    const expire = () => {
      if (performance.now() >= share.deadline) setState(previous => previous?.share === share
        ? { owner, share: { phase: 'expired' } } : previous)
    }
    const timer = setTimeout(expire, Math.max(0, Math.ceil(share.deadline - performance.now())))
    document.addEventListener('visibilitychange', expire)
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', expire) }
  }, [owner, share])

  async function submit(jpegBase64: string) {
    if (!client?.forwardRpc || !page || matches(active.current)) return
    active.current = owner
    let shareId = ''
    try {
      shareId = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
      setState({ owner, share: { phase: 'sharing', shareId } })
      const input = { ...page, shareId, observedAt: Date.now(), jpegBase64 }
      const receipt = parseMobileSnapshotReceipt(await client.forwardRpc('app.mobile.snapshot.share', input), input)
      if (matches(active.current)) setState({ owner, share: { phase: 'shared', receipt,
        deadline: performance.now() + (receipt.expiresAt - receipt.receivedAt) } })
    } catch {
      if (matches(active.current)) setState({ owner, share: shareId ? { phase: 'unknown', shareId } : { phase: 'unavailable' } })
    } finally {
      if (matches(active.current)) active.current = null
    }
  }

  async function withdraw() {
    if (!client?.forwardRpc || matches(active.current) || (share?.phase !== 'shared' && share?.phase !== 'unknown')) return
    active.current = owner
    const shareId = share.phase === 'shared' ? share.receipt.shareId : share.shareId
    setState({ owner, share: { phase: 'withdrawing', shareId } })
    try {
      const key = { shareId }
      const receipt = parseMobileSnapshotWithdrawal(await client.forwardRpc('app.mobile.snapshot.revoke', key), key)
      if (matches(active.current)) setState({ owner, share: { phase: receipt.status } })
    } catch {
      if (matches(active.current)) setState({ owner, share: { phase: 'unknown', shareId } })
    } finally {
      if (matches(active.current)) active.current = null
    }
  }
  function forget() {
    if (!matches(active.current)) setState(previous => previous && matches(previous.owner) ? undefined : previous)
  }
  return { owner, available: Boolean(client?.forwardRpc), share, submit, withdraw, forget, pending }
}
