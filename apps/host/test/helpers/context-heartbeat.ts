import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, vi } from 'vitest'
import type { AutomationHookParamsMap, ContinuousProgressLoop, UserContextChannel } from '@agentmux/core'
import { motePresenceSourceId, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { createHostContext } from '../../src/context/index.js'

export const target = { spaceId: 'space', zoneId: 'home', expectedResource: { hostId: 'local', workspaceId: 'motes', workspacePath: '/homes' } }
export const other = { ...target, spaceId: 'other' }
export const source = { adapterId: 'fixture', accountId: 'person', channelId: 'room' }
export const ref = { subscriptionId: 'first' }
export const person = { assertCurrent: async () => {} }
export const identity = { hostId: 'local', moteId: 'original' }
const main = { hostId: 'local', sessionId: 'private', displayWorkspaceId: 'space', groupId: 'group', tabId: 'tab', regionId: 'region' }
const managedSource = { sourceId: motePresenceSourceId(identity), revision: 'current' }
const cleanup: (() => void)[] = []
afterEach(() => { vi.restoreAllMocks(); for (const close of cleanup.splice(0)) close() })

export function fixture(automation=false, accountId=source.accountId, quotaBytes?: number, channels?: readonly UserContextChannel[], runtime?: import('@agentmux/automation/runtime').AutomationRuntime) {
  const root = mkdtempSync(join(tmpdir(), 'host-automation-')), path = join(root,'context.sqlite')
  let roleRevision=managedSource.revision
  let batch: string[] = [], mote = identity.moteId, current = main
  const collect = vi.fn<UserContextChannel['collect']>(async (_source, cursor, check) => {
    await check()
    return { cursor: String(Number(cursor)+1), more: false, events: batch.map(id =>
      ({ id, kind: 'text' as const, senderId: 'sender', at: 1, text: 'private body' })) }
  })
  const assertOwnAgent = vi.fn(async () => {})
  const send = vi.fn(async () => { throw new Error('No message dispatch') })
  const open = (quota = quotaBytes) => createHostContext({
    path, ...(runtime && {automation:runtime}), configurationPath: join(root,'configuration.json'), agentAudience: async () => ({ assertOwnAgent }),
    ...(quota === undefined ? {} : { quotaBytes: quota }),
    channels: channels ?? [{ adapterId: source.adapterId, account: async () => accountId, collect, send, ...(automation ? {capabilities:['automation' as const]} : {}) }],
    main: {
      async readCurrentMoteMain(home) {
        return { target: home, identity: { ...identity, moteId: mote }, status: 'ready', current, roleRevision,
          documentRevision: null, resource: null, issue: null }
      },
      async assertCurrent(snapshot) {
        if(snapshot.roleRevision!==roleRevision)throw Object.assign(Error('Main changed'),{code:'MOTE_MAIN_CHANGED'})
      }
    }
  })
  let host = open()
  cleanup.push(() => { host.close(); rmSync(root,{recursive:true,force:true}) })
  return {
    get host() { return host }, path, collect, send, assertOwnAgent,
    batch(...ids: string[]) { batch = ids },
    changeMote(id: string) { mote = id },
    changeMain(sessionId: string) { current = { ...main, sessionId }; roleRevision+='.' },
    reopen(quota?: number) { host.close(); host = open(quota) },
    grant(subscriptionId = ref.subscriptionId, channelId = source.channelId, home = target) {
      return host.owner.call('context.subscribe', { subscriptionId, target: home, source: { ...source, accountId, channelId }, userId:'local' }, person)
    },
    sync() { return host.owner.call('context.sync', ref, person) },
    set(enabled: boolean, subscriptionId = ref.subscriptionId, home: MotePreferencesTarget = target) {
      return host.automationHooks.call('automation.hook', { target: home, subscriptionId, enabled }, person)
    },
    history(options: Partial<AutomationHookParamsMap['automation.history']> = {}) {
      return host.automationHooks.call('automation.history',{ target, from: 0, to: Number.MAX_SAFE_INTEGER, ...options },person)
    },
    tick(submissionId: string, override: Partial<ContinuousProgressLoop> = {}) {
      return host.heartbeat(target,{ loopId: 'schedule', status: 'active', hostId:'local', agentSessionId: main.sessionId, managedSource,
        lastOutcome:'sent', lastInputRef:{ managedSource, inputKey: { agentSessionId: main.sessionId, submissionId } },
        ...override } as ContinuousProgressLoop)
    }
  }
}
