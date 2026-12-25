import type { ReturningRelay } from './connection/returning-relay'
import { StartupWorkface } from './recovery/startup-workface'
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
let startup: StartupWorkface | undefined
let returning: ReturningRelay | undefined
const lifetime = new AbortController()
export function shouldPreloadConversation() { return startup?.conversation }
export function takeStartup() {
  const result = { startup, returning }
  startup = undefined
  returning = undefined
  if (!result.returning) lifetime.abort()
  return result
}

if (!freshInstall()) {
  void loadMobileClient().catch(() => lifetime.abort())
  startup = StartupWorkface.read()
  if (startup && location.protocol === 'https:') {
    const { signal } = lifetime
    const release = () => { returning = undefined; lifetime.abort() }
    window.addEventListener('pagehide', release, { signal })
    window.addEventListener('hashchange', release, { signal })
    window.addEventListener('storage', event => {
      if (event.key === null || event.key === OFFER_KEY || event.key === DEVICE_WORKFACE_KEY) release()
    }, { signal })
    // Limit an unclaimed opening if the rest of the page never arrives. A claimed reader owns its own lifetime.
    const timer = setTimeout(release, 5_000)
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
    const candidate = startup
    void import('./connection/returning-relay').then(module => module.prepareReturningRelay(candidate, signal))
      .then(value => { if (!signal.aborted) returning = value }, release)
  }
}
