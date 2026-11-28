import { fixtureIso } from '../../../../../test/fixture-values.mjs'

export const surfacePending = '这条本地意图尚未发送，须由用户明确继续。'
export const draft = '保留这份尚未发送的阅读反馈。'
export const integrityCode = 'integrity deferred original'
export const integrityNativeCallId = 'integrity-native-tool'
export const integrityNativeCallPayload = 'integrity native call input'
export const integrityNativeId = 'integrity-native-tool-result'
export const integrityNativePayload = 'integrity native result output'
export const integrityNativeTime = fixtureIso(99_000)
export const integrityTailTime = fixtureIso(104_000)
export const directionImages = phase => ['current', 'original-readable', 'narrow',
  ...(phase === 'seed' ? ['keyboard-earlier', 'touch-earlier', 'bounded-return', 'followed'] : [])]
export const sceneNames = ['dense', 'longbody', 'surfaces', 'integrity']
export const tierScenes = ['tier-small', 'tier-large']
export const tierGapScene = 'tier-gap'
export const tierGapRecord = 'captured-process-without-summary'
export const tierGapOriginal = '这是所选版本的完整过程原文。'
export const tierOriginal = 'tier-original-payload'
export const tierTool = 'tier_read_tool'
const record = (id, turn, payload) => ({ timestamp: fixtureIso(turn * 1000), type: 'response_item',
  payload: { id, ...payload, internal_chat_message_metadata_passthrough: { turn_id: `reading-turn-${turn}` } } })
const message = (id, turn, role, text) => record(id, turn, { type: 'message', role,
  ...(role === 'assistant' ? { phase: 'final_answer' } : {}), content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] })
const longText = turn => `## 阅读结论 ${turn}\n\n` + Array.from({ length: 64 }, (_, paragraph) =>
  `段落 ${paragraph + 1}。正文在原来的记录内逐步呈现。连续回翻时，已经阅读的节点、选区和原始来源必须保留。`).join('\n\n')

/** Controlled Provider-format input, not output attributed to a vendor model. */
export function sceneRows(scene) {
  if (tierScenes.includes(scene) || scene === tierGapScene) {
    const large = scene === 'tier-large', turn = 1
    const rows = [message(scene + '-question', turn, 'user', '看执行过程时，保留已确认的原文。')]
    for (let step = 0; step < (large ? 80 : 12); step++) {
      const id = scene + '-step-' + step
      rows.push(record(id, turn, { type: 'function_call', call_id: id, name: tierTool,
        arguments: JSON.stringify({ text: tierOriginal + ':' + step + ':' + 'x'.repeat(large ? 16384 : 512) }) }))
    }
    rows.push(message(scene + '-answer', turn, 'assistant', '原结论先显示，执行细节按需打开。'))
    return rows
  }
  if (!sceneNames.includes(scene)) throw new Error('Unknown reading scene')
  const rows = []
  for (let turn = 1; turn <= 96; turn++) {
    rows.push({ type: 'turn_context', ordinal: 1000 + turn * 2, payload: { turn_id: `reading-turn-${turn}` } })
    rows.push(message(`${scene}-question-${turn}`, turn, 'user', `阅读问题 ${turn}：核对原记录、阅读锚点与未发送草稿。`))
    const integrityTargetTurn = scene === 'integrity' && turn === 96
    for (let step = 0; step < (scene === 'dense' ? 16 : 2); step++) {
      if (integrityTargetTurn && step === 1) rows.push({ ...record(integrityNativeCallId, turn, {
        type: 'function_call', call_id: integrityNativeCallId, name: 'integrity_read_tool',
        arguments: JSON.stringify({ text: integrityNativeCallPayload }) }), timestamp: fixtureIso(98_000) })
      else rows.push(record(`${scene}-step-${turn}-${step}`, turn, {
        type: 'reasoning', summary: [{ type: 'summary_text', text: `过程 ${turn}.${step}：读取准确原记录并保留来源。` }] }))
    }
    if (integrityTargetTurn) rows.push({ ...record(integrityNativeId, turn, {
      type: 'function_call_output', call_id: integrityNativeCallId, output: integrityNativePayload }), timestamp: integrityNativeTime })
    const text = scene === 'dense' ? `阅读结论 ${turn}：原记录保持完整，过程可展开。`
      : longText(turn) + (scene === 'integrity' ? '\n\n```text\n' + integrityCode + '\n```' : '')
    const answer = message(`${scene}-answer-${turn}`, turn, 'assistant', text)
    rows.push(integrityTargetTurn ? { ...answer, timestamp: fixtureIso(100_000) } : answer)
    rows.push({ type: 'event_msg', ordinal: 1001 + turn * 2, payload: { type: 'task_complete', turn_id: `reading-turn-${turn}` } })
  }
  return rows
}

export function appendRow(scene, suffix = 'desktop') {
  const row = message(`${scene}-${suffix}-appended-answer`, 97, 'assistant', scene === 'longbody' ? longText(97) : '追加结论：当前阅读锚点和原选区保持；原 Session 与未发送草稿没有改变。')
  return scene === 'integrity' ? { ...row, timestamp: integrityTailTime } : row
}
