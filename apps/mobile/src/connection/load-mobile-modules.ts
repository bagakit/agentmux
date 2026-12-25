// Reuse the exact import promise, including Vite's stylesheet readiness and
// failure. A speculative download never mounts a reader or starts a connection.
let shell: Promise<typeof import('../MobileApp')> | undefined
let conversation: Promise<typeof import('../conversation/conversation-content')> | undefined
export const loadMobileShell = () => shell ??= import('../MobileApp')
export const loadMobileConversation = () => conversation ??= import('../conversation/conversation-content')

type Workspace = typeof import('../conversation/conversation-workspace')
let workspace: Promise<Workspace> | undefined, prepared: Workspace | undefined
export function preparedMobileWorkspace() { return prepared }
export function loadMobileWorkspace() {
  return workspace ??= import('../conversation/conversation-workspace').then(module => prepared = module, error => {
    workspace = undefined
    throw error
  })
}
