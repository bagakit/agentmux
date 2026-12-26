import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { ConversationOpening, withMobileConversationReading, type MobileConversationBodyProps } from './mobile-conversation-reader'
import { MobileMoteComposer, mobileSessionComposerSource, mobileWelcomeComposerSource } from './mote-composer'
import { loadMobileWorkspace, preparedMobileWorkspace, useModuleRecovery } from '../connection/load-mobile-modules'
import { loadMobileEditor } from '../connection/load-mobile-editor'

type Workspace = typeof import('./conversation-workspace')
const Controls = createContext<{ workspace?: Workspace; retry?: () => void }>({})

function ConversationBody(props: MobileConversationBodyProps) {
  const { workspace, retry } = useContext(Controls)
  const visible = props.visible !== false
  useEffect(() => {
    // Only a visible composer needs the editor. The original slot owns errors
    // and retry, even if the optional controls have not finished downloading.
    if (!workspace && visible && !props.moteTarget) void loadMobileEditor().catch(() => {})
  }, [workspace, visible, props.moteTarget])
  if (workspace) return <workspace.MobileConversationBody {...props} />
  return <ConversationOpening reading={props.reader.reading} retry={retry} />
}

const common = { MobileConversationSurface: withMobileConversationReading(ConversationBody),
  MobileMoteComposer, mobileSessionComposerSource, mobileWelcomeComposerSource }
const EmptyPanel = () => <></>
type Views = typeof common & Omit<Workspace, 'MobileConversationBody'>

/** Keep Mote panels and the normal Reader independent. The prepared update
 * transaction must render synchronously, including the original editor. */
export default function ConversationContent({ children }: { children(views: Views): ReactNode }) {
  const [workspace, setWorkspace] = useState(preparedMobileWorkspace)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (workspace || failed) return
    let active = true
    void loadMobileWorkspace().then(module => { if (active) setWorkspace(module) }, () => { if (active) setFailed(true) })
    return () => { active = false }
  }, [workspace, failed])
  const retry = () => setFailed(false)
  useModuleRecovery(failed, retry)
  const pending = () => <ConversationOpening retry={failed ? retry : undefined} />
  const panels = workspace ?? { MobileMoteConversationStart: pending, MobileMoteStartRecovery: EmptyPanel,
    MotePeriodConversation: pending, MoteDirectThreads: EmptyPanel }
  return <Controls.Provider value={workspace ? { workspace } : failed ? { retry } : {}}>
    {children({ ...common, ...panels })}
  </Controls.Provider>
}
