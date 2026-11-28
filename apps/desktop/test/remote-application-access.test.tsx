import { fixturePath as _historyFixturePath } from "../../../test/fixture-values.mjs"
// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { ApplicationAccessConfiguration, ApplicationAccessOperation, ApplicationAccessPlan } from '@agentmux/core'
import { HostApplicationAccessPanel } from '../src/renderer/src/components/settings/HostApplicationAccessPanel'
import { HostSettingsPane } from '../src/renderer/src/components/settings/HostSettingsPane'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { installNoteCanvasGeometry } from './helpers/note-canvas-dom'
import { connectionsConfig } from '../scripts/fixtures/settings-connections/data'
import { fixtureEpoch as _historyFixtureEpoch } from '../../../test/fixture-values.mjs'


const dom = composerDOM(), config = connectionsConfig(composerConfig), host = config.hosts.find(item => item.id === 'host-01')!
const configuration: ApplicationAccessConfiguration = { profileId: 'application-rule', revision: 'rule-revision', profile: {
  label: 'Project tooling', applicationId: 'project-tool', accountId: 'expected-account', scopes: ['project:read'],
  source: { hostId: 'local', runtimeId: 'source-runtime', osAccount: 'source-user', command: _historyFixturePath("tools/source-connector"), args: ['--site', 'work'] },
  target: { hostId: host.id, runtimeId: 'target-runtime', osAccount: 'target-user', command: _historyFixturePath("tools/target-connector"), args: [] }
} }
const observation = (source: boolean) => ({ hostId: source ? 'local' : host.id, runtimeId: source ? 'source-runtime' : 'target-runtime',
  osAccount: source ? 'source-user' : 'target-user', status: source ? 'ready' as const : 'login-required' as const,
  applicationId: 'project-tool', accountId: source ? 'expected-account' : null, scopes: source ? ['project:read'] : [], revision: 'app-revision', transferable: true })
let plan: ApplicationAccessPlan
let operations: ApplicationAccessOperation[], applied: string[], queried: string[], listed: unknown[], rejectApply: boolean
const record = (id: string, succeeded = false): ApplicationAccessOperation => ({ operationId: id, profileId: configuration.profileId, planId: plan.planId,
  configurationRevision: configuration.revision, applicationId: configuration.profile.applicationId,
  source: { hostId: 'local', runtimeId: 'source-runtime', osAccount: 'source-user' }, target: { hostId: host.id, runtimeId: 'target-runtime', osAccount: 'target-user' }, accountId: 'expected-account', scopes: ['project:read'],
  createdAt: new Date(_historyFixtureEpoch(1, 0, 0)).toISOString(), updatedAt: new Date(_historyFixtureEpoch(1, 60, 0)).toISOString(), status: succeeded ? 'succeeded' : 'unknown', stage: succeeded ? 'complete' : 'import-dispatched' })
beforeEach(() => {
  installNoteCanvasGeometry()
  plan = { planId: 'comparison-1', profileId: configuration.profileId, configurationRevision: configuration.revision, createdAt: new Date(_historyFixtureEpoch(1, 0, 0)).toISOString(),
    disposition: 'transfer', accountId: 'expected-account', scopes: ['project:read'], source: observation(true), target: observation(false) }
  operations = []; applied = []; queried = []; listed = []; rejectApply = false
  const handler = async (method: string, params: Record<string, unknown>) => {
    if (method === 'settings.applications.ls') { listed.push(params.hostId); return { configurations: [configuration], operations } }
    if (method === 'settings.applications.plan') return structuredClone(plan)
    if (method === 'settings.applications.apply') {
      applied.push(params.operationId as string)
      if (rejectApply) throw Object.assign(new Error('This comparison is stale.'), { code: 'APPLICATION_ACCESS_PLAN_CHANGED' })
      operations = [record(params.operationId as string)]
      throw Object.assign(new Error('The original response was not received.'), { code: 'CONTROL_TIMEOUT' })
    }
    if (method === 'settings.applications.operation') {
      queried.push(params.operationId as string)
      return record(params.operationId as string, queried.length > 1)
    }
    throw new Error('Unexpected application method: ' + method)
  }
  vi.spyOn(api.applications, 'call').mockImplementation(handler as typeof api.applications.call)
  useAppStore.setState({ config, sessions: [], hostChecks: {} })
})
const panel = () => <HostApplicationAccessPanel host={host} committed={host} hosts={config.hosts} active />
async function click(text: string) {
  const button = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === text)
  expect(button, `Reachable action ${text}`).toBeTruthy()
  await act(async () => button!.click())
}

it('application-target: the actual Host workbench reads applications for the exact selected environment', async () => {
  await dom.render(<HostSettingsPane config={config} active onSave={async () => {}} />)
  await dom.click('[aria-label="List"]')
  await dom.click(`[data-host-disclosure="${host.id}"] [data-host-panel="agents"]`)
  expect(listed, 'Application panel consumes the exact selected Host').toEqual([host.id])
  expect(dom.container.querySelector('[aria-label="Application account synchronization"]')).toBeTruthy()
  expect(dom.container.textContent).toContain('Project tooling')
})

it('application-original: lost apply response keeps the original operation and reentry discovers it without another apply', async () => {
  await dom.render(panel())
  await click('Compare access')
  await click('Synchronize selected access')
  expect(applied).toHaveLength(1)
  const original = applied[0]!
  expect(dom.container.textContent).toContain('Synchronization result not confirmed')
  await click('Check original operation')
  expect(queried, 'Original operation ID is preserved').toEqual([original])
  await dom.render(<div />)
  await dom.render(panel())
  expect(dom.container.textContent, 'Reentry consumes the durable original result').toContain('Synchronization result not confirmed')
  await click('Check original operation')
  expect(queried, 'Original operation ID is preserved').toEqual([original, original])
  expect(applied, 'Observation never replays the transfer').toEqual([original])
  expect(dom.container.textContent).toContain('Target account and scopes verified')
})

it.each(['succeeded', 'failed', 'unknown', 'pending'] as const)('application-refresh: a lost response is reconciled with its %s record', async status => {
  await dom.render(panel())
  await click('Compare access')
  await click('Synchronize selected access')
  const original = applied[0]!
  expect(dom.container.textContent).toContain('Synchronization result not confirmed')
  operations = [{ ...record(original, status === 'succeeded'), status }]
  await click('Refresh')
  plan = { ...plan, planId: 'comparison-2', disposition: 'reuse',
    target: { ...observation(false), status: 'ready', accountId: plan.accountId, scopes: plan.scopes } }
  await click('Compare access')
  const verify = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Verify existing target access')
  const unresolved = status === 'pending' || status === 'unknown'
  expect(verify?.disabled).toBe(unresolved)
  expect(applied).toEqual([original])
  expect(queried).toEqual([])
  if (unresolved) {
    operations = []
    await click('Refresh')
    expect(verify!.disabled).toBe(true)
    await click('Check original operation')
    expect(queried).toEqual([original])
    expect(applied).toEqual([original])
  } else {
    await act(async () => verify!.click())
    expect(applied).toHaveLength(2)
    expect(applied[1]).not.toBe(original)
  }
})

it.each(['source', 'target', 'scopes', 'planId', 'operationId'] as const)('application-refresh: a different %s cannot resolve the original request', async field => {
  await dom.render(panel())
  await click('Compare access')
  await click('Synchronize selected access')
  const original = applied[0]!, result = record(original, true)
  operations = [{ ...result, [field]: field === 'source' || field === 'target'
    ? { ...result[field], runtimeId: 'other-runtime' } : field === 'scopes' ? ['other:read'] : 'other-id' }]
  await click('Refresh')
  expect(dom.container.textContent).toContain('Synchronization result not confirmed')
  expect(dom.container.textContent).not.toContain('Target account and scopes verified')
  await click('Check original operation')
  expect(queried).toEqual([original])
  expect(applied).toEqual([original])
})

it('application-refresh: direct verification cannot substitute another operation for the lost response', async () => {
  await dom.render(panel())
  await click('Compare access')
  await click('Synchronize selected access')
  vi.mocked(api.applications.call).mockResolvedValueOnce(record('another-operation', true))
  await click('Check original operation')
  expect(dom.container.textContent).toContain('does not match the original request')
  expect(dom.container.textContent).not.toContain('Target account and scopes verified')
  await click('Check original operation')
  expect(queried).toEqual(applied)
  expect(applied).toHaveLength(1)
})

it.each([true, false])('application-refresh: another unresolved rule blocks only overlapping target scopes, overlap=%s', async overlap => {
  const other = record('other-operation')
  operations = [{ ...other, planId: 'other-plan', profileId: 'other-rule',
    target: { ...other.target, hostId: 'another-route-to-the-original-runtime' },
    scopes: overlap ? [...other.scopes, 'project:write'] : ['project:write'] }]
  await dom.render(panel())
  await click('Compare access')
  const synchronize = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Synchronize selected access')
  expect(synchronize?.disabled).toBe(overlap)
  await act(async () => synchronize!.click())
  expect(applied).toHaveLength(overlap ? 0 : 1)
})

it('application-rejection: a typed pre-dispatch rejection preserves the comparison and permits a fresh one', async () => {
  rejectApply = true
  await dom.render(panel())
  await click('Compare access')
  await click('Synchronize selected access')
  expect(dom.container.textContent).toContain('This comparison is no longer current')
  expect(dom.container.textContent).not.toContain('Synchronization result not confirmed')
  expect(dom.container.textContent).toContain('expected-account')
  plan = { ...plan, planId: 'comparison-2' }
  await click('Compare access')
  const action = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Synchronize selected access')
  expect(action?.disabled, 'Known not-applied does not block the next valid comparison').toBe(false)
  expect(applied).toHaveLength(1)
})

it('application-configuration: editing exposes exact endpoint commands and independent argv without credential fields', async () => {
  await dom.render(panel())
  await click('Edit rule')
  const input = (label: string) => dom.container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!
  expect(input('Source connector command').value).toBe(_historyFixturePath("tools/source-connector"))
  expect(input('Source connector arguments').value).toBe('["--site","work"]')
  expect(input('Target OS account').value).toBe('target-user')
  expect(dom.container.querySelectorAll('input[type="password"]')).toHaveLength(0)
  await click('Refresh')
  expect(input('Source connector arguments').value, 'Metadata refresh preserves the open editor').toBe('["--site","work"]')
  expect(applied).toHaveLength(0)
})

it('application-late-read: an earlier list response cannot erase a newly accepted original operation', async () => {
  await dom.render(panel())
  let finish!: (value: { configurations: ApplicationAccessConfiguration[]; operations: ApplicationAccessOperation[] }) => void
  const earlier = new Promise<{ configurations: ApplicationAccessConfiguration[]; operations: ApplicationAccessOperation[] }>(resolve => { finish = resolve })
  vi.mocked(api.applications.call).mockImplementationOnce((async () => await earlier) as typeof api.applications.call)
  await dom.render(<HostApplicationAccessPanel host={host} committed={host} hosts={config.hosts} active={false} />)
  await dom.render(panel())
  await click('Compare access')
  await click('Synchronize selected access')
  await click('Check original operation')
  const original = applied[0]!
  await act(async () => finish({ configurations: [], operations: [] }))
  expect(dom.container.textContent, 'Earlier list cannot erase the accepted original result').toContain('Synchronization result not confirmed')
  expect(dom.container.textContent).toContain('Project tooling')
  expect(queried, 'Original operation ID is preserved').toEqual([original])
})

it('application-source: source Host edits the true target and removes a rule moved elsewhere while retaining the original operation', async () => {
  const source = config.hosts.find(item => item.id === 'local')!, other = config.hosts.find(item => item.id === 'host-02')!
  operations = [record('original-source-operation')]
  const original = vi.mocked(api.applications.call).getMockImplementation()!, saved: ApplicationAccessConfiguration[] = []
  vi.mocked(api.applications.call).mockImplementation((async (method: string, input: Record<string,unknown>) => {
    if (method === 'settings.applications.configure') {
      const result: ApplicationAccessConfiguration = { profileId: input.profileId as string, revision: 'saved-' + saved.length,
        profile: structuredClone(input.profile as ApplicationAccessConfiguration['profile']) }
      saved.push(result); return result
    }
    return original(method as never,input as never)
  }) as typeof api.applications.call)
  await dom.render(<HostSettingsPane config={config} active onSave={async () => {}} />)
  await dom.click('[aria-label="List"]'); await dom.click('[data-host-disclosure="local"] [data-host-panel="agents"]')
  expect(listed, 'Source Host consumes the same relevant rule owner').toEqual([source.id])
  const panel = () => dom.container.querySelector<HTMLElement>('[data-application-host="local"]')!
  expect(panel().textContent).toContain(`Manage application access involving ${source.label}.`)
  await click('Edit rule')
  const select = (side: string) => panel().querySelector<HTMLSelectElement>(`[aria-label="${side} environment"]`)!
  expect(select('Target').selectedOptions[0]?.textContent, 'Source context retains the actual registered target').toBe(host.label)
  expect([...select('Target').options].some(option => option.value === other.id), 'All registered targets remain selectable').toBe(true)
  async function changeSide(side: string, id: string) {
    await act(async () => { const field=select(side); field.value=id; field.dispatchEvent(new Event('change',{bubbles:true})) })
    await act(async () => { const field=panel().querySelector<HTMLInputElement>(`[aria-label="${side} Runtime ID"]`)!;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,'known-runtime-'+id);field.dispatchEvent(new Event('input',{bubbles:true})) })
  }
  await changeSide('Target',other.id); await click('Save application rule')
  expect(saved[0]?.profile.target.hostId).toBe(other.id)
  expect(panel().textContent, 'A rule is still related through its unchanged source').toContain('Project tooling')
  await click('Edit rule'); await changeSide('Source',other.id); await click('Save application rule')
  expect(saved[1]?.profile.source.hostId).toBe(other.id)
  expect(panel().querySelector('[aria-label="Application rules"]'), 'A saved rule unrelated to this Host leaves its rule projection').toBeNull()
  expect(panel().textContent).toContain('Synchronization result not confirmed')
  await click('Check original operation')
  expect(queried, 'Changing a rule never changes the original operation ID').toEqual(['original-source-operation'])
  expect(applied, 'Editing a rule never replays synchronization').toEqual([])
})

it('application-save-baseline: a confirmed delayed save advances only the baseline of a later same-rule draft', async () => {
  let confirm!: (value: ApplicationAccessConfiguration) => void
  const requests: Array<{ profileId: string; expectedRevision: string; profile: ApplicationAccessConfiguration['profile'] }> = []
  const original = vi.mocked(api.applications.call).getMockImplementation()!
  vi.mocked(api.applications.call).mockImplementation((async (method: string, input: Record<string,unknown>) => {
    if (method === 'settings.applications.configure') {
      requests.push(structuredClone(input) as typeof requests[number])
      if (requests.length === 1) return new Promise<ApplicationAccessConfiguration>(resolve => { confirm=resolve })
      return { profileId: configuration.profileId, revision: 'second-confirmed-revision', profile: input.profile }
    }
    return original(method as never,input as never)
  }) as typeof api.applications.call)
  await dom.render(panel()); await click('Edit rule'); await click('Save application rule')
  expect(requests).toHaveLength(1)
  const name = () => dom.container.querySelector<HTMLInputElement>('.application-access__fields label:first-child input')!
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(name(),'Later authored title');name().dispatchEvent(new Event('input',{bubbles:true})) })
  await act(async () => confirm({ profileId: configuration.profileId, revision: 'first-confirmed-revision', profile: requests[0]!.profile }))
  expect(name().value, 'Save response preserves every later authored field').toBe('Later authored title')
  await click('Save application rule')
  expect(requests[1]?.expectedRevision, 'Later draft uses the confirmed save revision').toBe('first-confirmed-revision')
  expect(requests[1]?.profile.label).toBe('Later authored title')
  expect(applied).toEqual([])
})
