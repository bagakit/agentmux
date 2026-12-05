import type { UserContextChannel } from '@agentmux/core'
import { createFeishuContextChannel } from './feishu.js'

export { createFeishuContextChannel } from './feishu.js'

/** User-channel authority is independent of bot enrollment and room bindings. */
export function createUserContextChannels(directory?: string): UserContextChannel[] {
  return [createFeishuContextChannel(directory)]
}
