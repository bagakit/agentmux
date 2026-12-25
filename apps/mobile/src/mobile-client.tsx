import { Capacitor } from '@capacitor/core'
import { MobileConnectionRoot } from './connection/MobileConnectionRoot'
import { getDeviceWorkface } from './recovery/device-workface'
import type { ReturningRelay } from './connection/returning-relay'
import type { StartupWorkface } from './recovery/startup-workface'
import { createBrowserPlatform } from './platform/browser'
import { createNativePlatform } from './platform/native/device'
import { parseConnectionLinkUrl, type ConnectionOffer, type ConnectionPin } from '@agentmux/relay/offer'
import '@agentmux/client-ui/styles.css'

const overlayContainer = () => document.getElementById('mobile-overlays')!
const browser = createBrowserPlatform({ overlayContainer })
const native = Capacitor.isNativePlatform()
const adapted = native ? createNativePlatform(browser) : null

export function mobileClient(selected?: ConnectionOffer, startup?: StartupWorkface, returning?: ReturningRelay) {
  if (startup && !location.hash) getDeviceWorkface(undefined, startup)
  let offer = selected
  let pin: ConnectionPin | undefined
  let linkIssue: string | undefined
  if (!selected) {
    try {
      const link = parseConnectionLinkUrl(location.href)
      if (link?.kind === 'offer') offer = link.offer
      else if (link?.kind === 'pin') pin = link.pin
    } catch { linkIssue = '连接链接无法读取，请在 Mac 重新复制完整链接。' }
    if (offer) history.replaceState(null, '', location.pathname + location.search)
  }
  return <MobileConnectionRoot platform={adapted?.platform ?? browser} native={native}
    {...(returning ? { returning } : {})} {...(offer ? { offer } : {})} {...(pin ? { pin } : {})} {...(linkIssue ? { linkIssue } : {})}
    {...(adapted ? { focusComposer: adapted.focusComposer } : {})} />
}
