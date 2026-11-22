import { createSpeakerResolver } from '@agentmux/client-ui/conversation-speaker'
import { ActivityView } from '../../../src/renderer/src/components/ActivityView'
import { DesktopClientUiProvider } from '../../../src/renderer/src/components/DesktopClientUiProvider'

export function DensityDesktop({ data, visible }: { data: { expected: { sessionId: string } }; visible?: boolean }) {
  return <DesktopClientUiProvider><ActivityView sessionId={data.expected.sessionId} executionHostId="local" items={[]} capability="complete-events"
    describeSpeaker={createSpeakerResolver({ currentSession: { id: data.expected.sessionId, label: 'Conversation review', providerId: 'codex' } })}
    conversationReading={{ reference: { hostId: 'local', agentSessionId: data.expected.sessionId }, identity: 'original-reading', enabled: true, opened: true,
      ...(visible === undefined ? {} : { consumer: { visible, activityShown: true, viewMode: 'conversation' } }) }} />
  </DesktopClientUiProvider>
}
