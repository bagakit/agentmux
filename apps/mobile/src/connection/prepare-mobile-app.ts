import { deferMobileSurface } from '../navigation/defer-mobile-surface'
import { getDeviceWorkface } from '../recovery/device-workface'
import { mobileUpdateFragment } from './reload-identity'
import { loadMobileEditor } from './load-mobile-editor'
import { loadMobileConversation, loadMobileShell, loadMobileWorkspace } from './load-mobile-modules'

export const MobileConversation = deferMobileSurface('对话', loadMobileConversation)

/** Start both downloads together for a returning device. Do not read navigation before the reload transaction. */
let preparation: Promise<typeof import('../MobileApp')> | undefined
export function prepareMobileApp() {
  if (preparation) return preparation
  const app = loadMobileShell()
  const restoring = location.hash === mobileUpdateFragment
  if (restoring || getDeviceWorkface().hasConversationWorkface()) {
    const conversation = MobileConversation.prepare()
    // Start the rich controls alongside the connection, after the transport SDK.
    const workspace = loadMobileWorkspace()
    if (restoring) return preparation = Promise.all([app, conversation, workspace, loadMobileEditor()]).then(([module]) => module)
    // A missing conversation chunk has its own recovery UI and must not block other workfaces.
    void workspace.catch(() => {})
    void conversation.catch(() => {})
  }
  return preparation = app
}
