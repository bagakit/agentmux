import type { SpaceSnapshot, SpaceAuthorityRef } from '@agentmux/core'
import type { SpaceLinkAddress } from '@agentmux/core'
import type { MoteDefaultConversation, MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import type { FolderSpaceResource } from '@agentmux/core/space-folder'
import type { SpaceMountRecord } from './space-mount'

export type LinkedMoteAddress = { hostId: string; address: SpaceLinkAddress }
export type LinkedMoteAvatarTarget = { workspaceId: string; topicId: string }

/** Retained receipt identity and readable names. Host ID is the observing device's carrier. */
export type LinkedMote = LinkedMoteAddress & {
  reference: SpaceAuthorityRef
  name: string
  baseName: string
  workspaceName: string
  avatar?: LinkedMoteAvatarTarget
}

export type LinkedMoteSource = {
  entry: LinkedMote
  location: SpaceMountRecord
  resource: FolderSpaceResource
  snapshot: SpaceSnapshot
  /** Inner Host and workspace belong to the answering Runtime. */
  target: MotePreferencesTarget
  current: MoteDefaultConversation | null
  issue: string | null
}
