import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { mountThemeRuntime } from '@agentmux/client-ui/theme'
import { ActivityView } from '../../../src/renderer/src/components/ActivityView'
import { DesktopClientUiProvider } from '../../../src/renderer/src/components/DesktopClientUiProvider'
import { activityReadingProps } from '../../../test/helpers/activity-reading-props'
import { api } from '../../../src/renderer/src/lib/api'
import '../../../src/renderer/src/styles/index.css'
import './scene.css'

const params = new URLSearchParams(location.search)
mountThemeRuntime(window, { appAppearance: params.has('light') ? 'light' : 'dark' })
const frame = await fetch(params.has('large') ? './large.json' : './small.json').then(result => result.json())
const costs = { reads: 0, watches: 0 }
const reading = activityReadingProps({ control: { hostId: 'local', agentSessionId: 'reader' }, label: '审阅 Agent' })
Object.assign(api.conversation, {
  readAgentConversation: async () => { ++costs.reads; return frame.page },
  readConversationChanges: async () => frame.changes,
  observeConversation: async () => {
    ++costs.watches
    const controller = new AbortController()
    return { sourceHostId: frame.page.sourceHostId, scope: frame.page.scope, closed: controller.signal, dispose: () => controller.abort() }
  }
})
function Scene() {
  const [revision, update] = useState(0)
  Object.assign(window, { referenceProof: { costs, update: () => update(n => n + 1) } })
  return <main className="reference-preview" data-host-revision={revision}><header>对话 <span>发布检查</span></header>
    <DesktopClientUiProvider><ActivityView {...reading} displayState="done" /></DesktopClientUiProvider>
    <footer><textarea aria-label="回复草稿" defaultValue="我正在核对重开的验收条件。" /></footer>
  </main>
}
createRoot(document.querySelector('#root')!).render(<Scene />)
