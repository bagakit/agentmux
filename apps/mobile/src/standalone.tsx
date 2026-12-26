import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { deviceRelayIdentity } from './connection/relay-identity'
import { exportPublicKey } from '@agentmux/relay/e2ee'
import type { ConnectionOffer } from '@agentmux/relay/offer'
import { BrandIcon } from '@agentmux/client-ui/components/BrandIcon'
import { MobileGatewayAccess } from './connection/MobileGatewayAccess'
import { freshInstall, loadMobileClient, shouldPreloadConversation, takeStartup } from './standalone-start'
import { loadMobileConversation, loadMobileShell, useModuleRecovery } from './connection/load-mobile-modules'
import './connection/startup.css'
import './mobile.css'
import './connection/connection.css'

// Never replace a key for a paired installation. Another tab may have paired during the IDB read.
async function firstAccessKey() {
  const changed = '设备记录已更新，请重新打开网页核对原设备。'
  if (!freshInstall()) throw Error(changed)
  const pair = await deviceRelayIdentity()
  if (!freshInstall()) throw Error(changed)
  return exportPublicKey(pair.publicKey)
}

const root = createRoot(document.getElementById('root')!)
async function open(offer?: ConnectionOffer) {
  const client = loadMobileClient()
  void loadMobileShell().catch(() => {})
  if (shouldPreloadConversation()) void loadMobileConversation().catch(() => {})
  const { mobileClient } = await client
  const { startup, returning } = takeStartup()
  root.render(mobileClient(offer, startup, returning))
}

function GatewayStart() {
  const [status, setStatus] = useState<'idle' | 'opening' | 'failed'>('idle')
  function start(offer?: ConnectionOffer) {
    if (status === 'opening') return
    setStatus('opening')
    void open(offer).catch(() => setStatus('failed'))
  }
  return <main className="mobile-app mobile-gateway-start">
    <section className="mobile-connect-page" data-connect-state="unpaired">
      <BrandIcon className="mobile-connect-dragon" size={72} alt="AgentMux" />
      <h1>连接你的 Mac</h1>
      <div className="mobile-connect-panel"><MobileGatewayAccess unpaired readKey={firstAccessKey} pending={status === 'opening'} onConnect={start} /></div>
      {status === 'failed' && <p role="alert">工作面加载失败，链接仍在此页。请检查网络后再试。</p>}
      <button type="button" className="mobile-secondary mobile-connect-details" disabled={status === 'opening'} onClick={() => start()}>连接与设备设置</button>
    </section>
  </main>
}
function ClientFailure() {
  const [pending, setPending] = useState(false)
  function retry() {
    setPending(true)
    void open().catch(() => setPending(false))
  }
  useModuleRecovery(!pending, retry)
  return <main className="mobile-startup" role="alert">
    <p>工作面暂未加载。请检查网络后重新打开，设备记录仍保留。</p>
    <button type="button" disabled={pending} onClick={retry}>{pending ? '正在准备工作面' : '重试加载'}</button>
    <button type="button" onClick={() => location.reload()}>重新打开</button>
  </main>
}
if (freshInstall()) root.render(<GatewayStart />)
else void open().catch(() => root.render(<ClientFailure />))
