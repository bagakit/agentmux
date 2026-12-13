// Use the same Host upgrade as startup, with an explicit original workspace and a revision for writes.
import { parseArgs } from 'node:util'
import { isAbsolute } from 'node:path'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { upgradeTopicStorage } from '@agentmux/host/content-owner'

const { values } = parseArgs({ options: {
  'scratch-root': { type: 'string' }, state: { type: 'string' }, revision: { type: 'string' },
  'survey-zone-ids': { type: 'string' }, execute: { type: 'boolean' }, help: { type: 'boolean' }
} })
const path = values['scratch-root'], execute = values.execute === true
if (values.help || !path || !isAbsolute(path) || (values.state !== undefined && !isAbsolute(values.state)) ||
    (execute ? !/^(0|[1-9]\d*)$/u.test(values.revision ?? '') || !Number.isSafeInteger(Number(values.revision)) : values.revision !== undefined)) {
  console.log('Usage: upgrade-topic-storage.mjs --scratch-root ABSOLUTE_PATH [--state ABSOLUTE_PATH] [--survey-zone-ids JSON_ARRAY] [--execute --revision NUMBER]')
  if (!values.help) process.exitCode = 2
} else {
  const collected = values['survey-zone-ids'] === undefined ? undefined : JSON.parse(values['survey-zone-ids'])
  if (collected !== undefined && (!Array.isArray(collected) || collected.some(id => typeof id !== 'string' || !id.trim())))
    throw new Error('Supply the confirmed Survey Zone IDs as a JSON array, or omit the option to defer workface binding.')
  const result = await upgradeTopicStorage({
    ...(collected ? { surveyZoneIds: new Set(collected) } : {}),
    state: new AgentMuxSpatialStateStore(values.state),
    workspace: { id: SCRATCH_WORKSPACE_ID, hostId: 'local', path }, execute,
    ...(execute ? { expectedRevision: Number(values.revision) } : {})
  })
  console.log(JSON.stringify(result))
  if (result.issues.length) process.exitCode = 1
}
