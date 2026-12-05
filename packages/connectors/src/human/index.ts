import type { UserContextChannel } from '@agentmux/core'
import { createFeishuContextChannel } from './feishu.js'
import { createSlackContextChannel } from './slack.js'

export { createFeishuContextChannel, createSlackContextChannel }

/** User-channel authority is independent of bot enrollment and room bindings. */
export function createUserContextChannels(directory?: string): UserContextChannel[] {
  return [createFeishuContextChannel(directory), createSlackContextChannel(directory)]
}
