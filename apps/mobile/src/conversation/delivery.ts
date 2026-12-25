import { describeError } from '@agentmux/client-ui/error-presentation'
// Only a presentation hint for a known rejection. Diagnostics never authorize a write.
export function unsentPromptSummary(code?: string): string {
  switch (code) {
    case 'AGENT_PROMPT_CONDITION_CHANGED': return '对话已有新输入 · 草稿已保留'
    case 'AGENT_TURN_END_UNCONFIRMED': return '上轮未确认结束 · 草稿已保留'
    case 'AGENT_PROMPT_PREPARATION_FAILED': return '发送准备失败 · 草稿已保留'
    case 'AGENT_PROMPT_INPUT_UNCONFIRMED': return '对话未核实 · 草稿已保留'
    case 'CONTROL_UNAVAILABLE': return '连接未就绪 · 草稿已保留'
    case 'CONTROL_UNAUTHORIZED':
    case 'CONTROL_FORBIDDEN': return '访问被拒绝 · 草稿已保留'
    default: return '尚未发送 · 草稿已保留'
  }
}

export function errorMessage(error: unknown): string {
  const value = describeError(error)
  return `${value.message}${value.code ? ` [${value.code}]` : ''}${value.detail ? `\n${value.detail}` : ''}`
}
