import { OFFER_KEY } from './connection/offer-key'
import { DEVICE_WORKFACE_KEY } from './recovery/device-storage-lock'

// An empty HTTPS installation can accept a link without downloading Hosted or the editor.
// All original links, saved workfaces and inconclusive storage reads go straight to the client.
export function freshInstall() {
  try {
    return location.protocol === 'https:' && !location.hash && localStorage.getItem(OFFER_KEY) === null &&
      localStorage.getItem(DEVICE_WORKFACE_KEY) === null
  } catch { return false }
}

// This small module also runs directly from the standalone document. Start
// fetching the SDK before React finishes downloading. The normal entry owns
// rendering, failures and any subsequent change of device or navigation.
let client: Promise<typeof import('./mobile-client')> | undefined
export function loadMobileClient() {
  return client ??= import('./mobile-client').catch(error => {
    client = undefined
    throw error
  })
}
if (!freshInstall()) void loadMobileClient().catch(() => {})
