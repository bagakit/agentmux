import { useMemo } from 'react'
import type { MotePresenceReading } from '@agentmux/core/mote-preferences'
import { Button } from '@agentmux/client-ui/components/Button'
import type { MoteWorkfaceScope } from '../lib/mote-workface'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useAppStore } from '../store'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { MoteSettingsPortrait } from './MoteSettingsSections'
import { moteHeartbeatInputMatchesCheck, moteHeartbeatPresentation } from '../lib/mote-heartbeat-presentation'
import { originalMoteHeartbeatReport, sameMoteHeartbeatReference, type MoteHeartbeatReports } from '../lib/mote-heartbeat-report'
import { moteConnectionTarget } from '../lib/mote-connection-default'

const Refresh = semanticIconComponent('action.refresh')
const Info = semanticIconComponent('status.info')

function Stamp({ value, locale }: { value: number; locale?: string }) {
  return <time dateTime={new Date(value).toISOString()}>{new Date(value).toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time>
}

type HeartbeatDelivery = NonNullable<MotePresenceReading['input']>['delivery']

/** The checker's first screen keeps the original receipt visible while a new read is pending. */
export function MoteHeartbeatCheckStatus({ reading, checking, checked, issue, unavailable, legacyDelivery }: {
  reading?: MotePresenceReading | undefined
  checking: boolean
  checked: boolean
  issue?: string | null | undefined
  unavailable: boolean
  legacyDelivery?: HeartbeatDelivery | undefined
}) {
  const schedule = reading?.schedule
  const ref = schedule?.lastInputRef, input = reading?.input
  const recorded = input?.status === 'confirmed' && sameMoteHeartbeatReference(input.reference, ref) ? input : undefined
  const sameCheck = Boolean(schedule && moteHeartbeatInputMatchesCheck(schedule))
  const delivery = legacyDelivery ?? (sameCheck ? recorded?.delivery : undefined)
  const reason = schedule?.pause?.reason
  const pending = schedule?.lastOutcome === 'unknown' || reason === 'input-unconfirmed'
  const observationIssue = issue || reading?.issue

  let title = '巡查状态待核对', detail = '暂未确认原安排。你可以继续聊天，稍后再来核对。'
  if (reason === 'persistence-unconfirmed') {
    title = '巡查安排保存待核对'
    detail = '原设备尚未确认保存结果。你可以核对原安排及这次的记录。'
  } else if (reason === 'timing-unrepresentable') {
    title = '下次巡查时间待调整'
    detail = '原安排无法计算下一次巡查时间。可在巡查设置中查看间隔。'
  } else if (delivery === 'native-admitted') {
    title = 'Agent 已接收这次巡查'
    detail = schedule?.status === 'paused' ? '可在巡查设置中查看后续安排。'
      : '无需重发。收到指令并不代表巡查已完成。'
  } else if (delivery === 'not-applied') {
    title = '这次巡查指令未送出'
    detail = '这次投递没有生效。可在巡查设置中查看后续安排。'
  } else if (pending) {
    title = '本次巡查投递待核对'
    detail = delivery === 'terminal-confirmed' ? '输入已写入终端，还不能确认 Agent 是否接收。无需重发。'
      : '还不能确认 Agent 是否收到巡查指令。无需重发，可以继续聊天。'
  } else if (reason === 'preparation') {
    title = '正在准备巡查'
    detail = '这次安排仍在准备中。可以稍后核对，无需手动发送。'
  } else if (schedule && !unavailable) {
    title = schedule.status === 'paused' ? '巡查已暂停' : schedule.status === 'stopped' ? '巡查已结束' : '已读到原巡查安排'
    detail = schedule.status === 'active' ? '后续巡查按原安排进行。' : '可在巡查设置中查看原安排。'
  }

  const deliveryText = {
    'native-admitted': 'Agent 已接纳', 'terminal-confirmed': '已写入终端，接纳待核对',
    'not-applied': '确认未送出', 'unconfirmed': '投递待核对',
  }
  const nativeText = { completed: '本次处理已结束', failed: '本次处理失败', interrupted: '本次处理已中断',
    unsupported: '原执行器没有本次处理回执', unknown: '本次处理结果待核对' }
  return <section className="mote-heartbeat-check" aria-label="巡查详情">
    <h3 tabIndex={-1}>{title}</h3>
    <p>{detail}</p>
    {schedule ? <dl>
      <dt>后续巡查</dt><dd>{schedule.status === 'paused' ? '已暂停' : schedule.status === 'stopped' ? '已结束' : '按原安排进行'}</dd>
      {schedule.lastTickAt !== undefined ? <><dt>最近检查</dt><dd><Stamp value={schedule.lastTickAt} locale="zh-CN" /></dd></> : null}
      {delivery ? <><dt>本次投递</dt><dd>{deliveryText[delivery]}</dd></> : pending ? <><dt>本次投递</dt><dd>尚未确认</dd></> : null}
      {recorded && sameCheck ? <><dt>处理结果</dt><dd>{nativeText[recorded.nativeResult.state]}</dd></> : null}
      {schedule.status === 'active' && !unavailable ? <><dt>下次检查</dt><dd><Stamp value={schedule.nextCheckAt} locale="zh-CN" /></dd></> : null}
    </dl> : null}
    <p role="status">{checking ? '正在核对…' : unavailable
      ? schedule ? '暂时读不到最新记录，仍显示上次结果。' : '暂时读不到原巡查安排。'
      : checked ? '已核对这次巡查的记录。' : '重新核对只会读取巡查记录。'}</p>
    {observationIssue || schedule ? <details>
      <summary>查看记录</summary>
      {observationIssue ? <p>{observationIssue}</p> : null}
      {schedule?.lastDecision && schedule.lastDecision !== observationIssue ? <p>{schedule.lastDecision}</p> : null}
      {pending && !schedule?.pendingCompletion && !sameCheck && !legacyDelivery ? <p>暂缺本次投递的原输入引用。</p> : null}
      {schedule ? <dl><dt>原安排</dt><dd><code>{schedule.loopId}</code></dd>
        {schedule.pause?.pausedAt !== undefined ? <><dt>暂停时间</dt><dd><Stamp value={schedule.pause.pausedAt} locale="zh-CN" /></dd></> : null}
        {recorded && !sameCheck ? <><dt>保留的输入记录</dt><dd>{deliveryText[recorded.delivery]} · <Stamp value={recorded.reference.preparedAt} locale="zh-CN" /></dd></> : null}
        {schedule.pendingCompletion || ref ? <><dt>原输入引用</dt><dd><code>{schedule.pendingCompletion?.operationId ?? ref?.inputKey.submissionId}</code></dd></> : null}</dl> : null}
    </details> : null}
  </section>
}

/** A reading of the original Host schedule. Appearance never supplies execution facts. */
export function MoteHeartbeatStatus({ scope, reading, reports, onOpenPath, loading, issue, onRefresh, actions, controls, settings = false, detailsActions, visible = true, unavailable = false, summaryEntry }: {
  scope: MoteWorkfaceScope; reading?: MotePresenceReading | undefined; loading?: boolean | undefined; issue?: string | null | undefined
  onRefresh(): void; actions?: import('react').ReactNode; controls?: import('react').ReactNode; detailsActions?: import('react').ReactNode; visible?: boolean
  unavailable?: boolean
  summaryEntry?: import('react').ReactNode
  settings?: boolean
  reports?: MoteHeartbeatReports | undefined
  onOpenPath?: ((path: string) => Promise<unknown>) | undefined
}) {
  const bindings = useAppStore(state => state.spaceZoneBindings)
  const resourceTarget = useMemo(() => moteConnectionTarget(scope, bindings), [scope, bindings])
  const schedule = reading?.schedule
  const input = reading?.input, ref = schedule?.lastInputRef
  const report = originalMoteHeartbeatReport(ref, schedule?.loopId, reports)
  const guidance = reading?.guidance
  const native = input?.nativeResult.state
  const resultLabel = native === 'completed' ? 'This input finished' : native === 'failed' ? 'This input failed' : native === 'interrupted' ? 'This input was interrupted' : 'Execution result unconfirmed'
  const deliveryLabel = input?.delivery === 'native-admitted' ? 'Input accepted' : input?.delivery === 'terminal-confirmed' ? 'Sent · acceptance unconfirmed' : input?.delivery === 'not-applied' ? 'Confirmed not sent' : 'Delivery unconfirmed'
  const status = unavailable ? 'unconfirmed' : schedule?.status === 'stopped' ? 'stopped' : reading?.status ?? (loading ? 'unread' : 'unconfirmed')
  const title = { active: schedule?.lastOutcome === 'unknown' ? 'Delivery needs checking' : 'Heartbeat scheduled', paused: 'Heartbeat paused', disabled: 'Heartbeat off', unbound: 'No heartbeat target confirmed yet', unconfirmed: 'Schedule not yet confirmed', stopped: 'Heartbeat stopped', unread: 'Reading the actual schedule' }[status]
  const pauseExplanation = schedule?.status === 'paused' ? <p>{moteHeartbeatPresentation(reading, false).detail}</p> : null
  const reportSummary = report ? <p className="mote-heartbeat__report-summary"><span>Agent report</span>{report.report.summary}</p> : null
  const statusIssue = issue || !schedule && reading?.issue ? <p className="mote-heartbeat__issue" role="status">{issue ?? reading?.issue}</p> : null
  const refresh = <IconButton type="button" aria-label="Refresh actual schedule" title="Refresh actual schedule" disabled={loading} onClick={onRefresh}>
    <Refresh size={14} aria-hidden />
  </IconButton>
  const readout = <div className="mote-heartbeat__reading" role="status">
      {!settings ? pauseExplanation : null}
      {schedule ? <dl>
        {schedule.everyMs && !controls ? <><dt>Interval</dt><dd>{schedule.everyMs / 60000} min</dd></> : null}
        <dt>Last check</dt><dd>{schedule.lastTickAt !== undefined ? <Stamp value={schedule.lastTickAt} /> : 'No recorded check yet'}<span className="mote-heartbeat__subline">{schedule.lastOutcome === 'unknown' ? 'Delivery unconfirmed' : schedule.lastOutcome === 'sent' ? 'Host accepted input' : schedule.lastOutcome === 'skipped' ? 'No input sent on this check' : 'No confirmed delivery yet'}</span></dd>
        {schedule.status === 'paused' && schedule.pause?.pausedAt !== undefined ? <><dt>Paused since</dt><dd><Stamp value={schedule.pause.pausedAt} /></dd></> : null}
        {ref ? <><dt>Last input</dt><dd><Stamp value={ref.preparedAt} /><span className="mote-heartbeat__subline">{deliveryLabel}</span></dd></> : null}
        {ref ? <><dt>Result</dt><dd>{resultLabel}</dd></> : null}
        {status === 'active' ? <><dt>Next opportunity</dt><dd><Stamp value={schedule.nextCheckAt} /></dd></> : null}
      </dl> : <p>{status === 'unbound' ? 'Start or choose this Mote’s main Agent to arrange automatic checks.' : status === 'disabled' ? 'Turn on heartbeat below to arrange automatic checks.' : 'Saved settings alone do not confirm that heartbeat is running.'}</p>}
    </div>
  const workReport = ref ? <details className="mote-heartbeat__report"><summary>{report ? 'Report and saved Ideas' : 'Work report not confirmed'}</summary>
      {report ? <><p className="mote-heartbeat__attribution">Reported by this Mote’s Agent · separate from input completion</p>
        {report.report.actions.map((action, index) => action.kind === 'idea' ? <div className="mote-heartbeat__idea" key={index}><span>{action.path}</span><small>{report.ideaEvidence.find(item => item.actionIndex === index)?.status === 'committed-note' ? 'Note commit confirmed' : report.ideaEvidence.find(item => item.actionIndex === index)?.status === 'observed-file' ? 'File revision observed' : 'Saved revision unconfirmed'}</small>
          {onOpenPath && resourceTarget && action.resource.hostId === resourceTarget.expectedResource.hostId && action.resource.workspaceId === resourceTarget.expectedResource.workspaceId && action.resource.workspacePath === resourceTarget.expectedResource.workspacePath && action.resource.zoneId === resourceTarget.zoneId ? <Button type="button" onClick={() => void onOpenPath(scope.rootPath + '/' + action.path)}>Open Idea</Button> : null}</div> : null)}
        <p>{report.report.inspected.some(item => item.sourceStatus === 'unconfirmed') ? 'Some declared sources remain unconfirmed.' : 'The report describes the Agent’s stated reading scope.'}</p></>
        : <p>{reports?.issue ?? (reports?.page?.next ? 'This bounded report page does not confirm a report for this input. Earlier reports remain in the original history.' : 'No report for this exact input was confirmed in this read. This does not mean nothing changed.')}</p>}
      {native === 'unsupported' ? <p>Your Agent can keep working in the original conversation. This Provider does not link terminal input to its exact execution result.</p> : input?.returnedIdle && native === 'unknown' ? <p>The original input returned idle. That alone does not confirm that it was processed or that work is complete.</p> : null}
    </details> : null
  const scheduleDetails = schedule ? <details className="mote-heartbeat__details"><summary>Original schedule details</summary>
      {summaryEntry ? <p>{title}</p> : null}
      {settings || summaryEntry ? readout : null}
      {schedule.lastDecision ? <p>{schedule.lastDecision}</p> : null}
      {reading?.issue ? <p>{reading.issue}</p> : null}
      {schedule.pendingCompletion ? <p>Original input: <code>{schedule.pendingCompletion.operationId}</code>. An unconfirmed delivery is inspected before another input is considered.</p> : null}
      <dl><dt>Arrangement</dt><dd><code>{schedule.loopId}</code></dd>{ref ? <><dt>Original input</dt><dd><code>{ref.inputKey.attemptId ?? ref.inputKey.submissionId}</code></dd><dt>Prepared</dt><dd><Stamp value={ref.preparedAt} /></dd></> : <><dt>Original input</dt><dd>No retained input reference</dd></>}{schedule.status === 'paused' && schedule.pause?.pausedAt === undefined ? <><dt>Paused since</dt><dd>Original pause time not recorded</dd></> : null}</dl>
      {detailsActions}
    </details> : null
  const guidanceStatus = guidance ? <p className="mote-heartbeat__guidance-status">{!unavailable && guidance.adoptedRevision === guidance.availableRevision ? 'Current work cycle adopted' : 'Work cycle adoption not confirmed'}</p> : null
  if (summaryEntry) return <section className="mote-heartbeat mote-heartbeat--summary" data-mote-maintenance-status={status} aria-label="Mote heartbeat" aria-busy={loading || undefined}>
    <div className="mote-heartbeat__summary-actions">{summaryEntry}{refresh}</div>
    {statusIssue}
    {reportSummary}
    {guidanceStatus}
    {workReport}
    {scheduleDetails}
  </section>
  return <section className="mote-heartbeat" data-mote-maintenance-status={status} data-settings={settings || undefined} aria-label="Mote heartbeat" aria-busy={loading || undefined}>
    {settings ? <header className="mote-heartbeat__settings-status" role="status">
      <Info size={15} aria-hidden />
      <div><h3>{status === 'unbound' ? 'Checks are waiting for a main Agent' : title}</h3>
        {status === 'active' && schedule && schedule.lastOutcome !== 'unknown' ? <span>Next check <Stamp value={schedule.nextCheckAt} /></span> : null}
        {pauseExplanation}
      </div>
      {refresh}
    </header> : <>
    <header className="mote-heartbeat__identity">
      <MoteSettingsPortrait scope={scope} visible={visible} />
      <div><h3>{scope.topic.title}</h3><span className="mote-heartbeat__eyebrow">{title}</span></div>
    </header>
    <p className="mote-heartbeat__purpose">Keeps an eye on your goals, work and unfinished commitments.</p>
    </>}
    {statusIssue}
    <div className="mote-heartbeat__actions">{actions}{!settings ? <Button type="button" disabled={loading} onClick={onRefresh}>{loading ? 'Reading…' : 'Refresh actual schedule'}</Button> : null}</div>
    {controls ? <div className="mote-heartbeat__controls" role="group" aria-label="Care preferences">{controls}</div> : null}
    {reportSummary}
    {guidanceStatus}
    {!settings ? readout : null}
    {workReport}
    {scheduleDetails}
  </section>
}
