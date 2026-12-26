import type { AgentInteractionLabels } from '@agentmux/client-ui/components/AgentInteractionCard'

export const mobileInteractionLabels: AgentInteractionLabels = {
  elevatedAccess: '请求提升权限', abstain: '交回原生端', abstainHint: '交回原生端处理，不批准也不拒绝',
  terminalReview: '终端处理结果未知', showReview: '查看原权限请求', closeReview: '收起权限请求',
  unanswered: '未答', goToQuestion: number => `前往第 ${number} 题`,
  once: '仅本次', always: '持续', scopeUnknown: '效力未知',
  readOnly: '只读 · 请回到对应对话答复', sending: '正在发送答复…', completed: '请求已完成',
  unknown: '答复是否送达尚未确认', saved: '答复已保存 · 投递待确认', awaiting: '已答复 · 等待确认',
  pending: '等待确认', unavailable: '暂时无法答复 · 可查看对话', needed: '需要你答复',
  inspect: '核对这次答复', details: '详情', tool: '工具', terminal: '查看终端',
  toolDescription: '来自工具请求', originalToolParameters: '原始参数',
  retry: '可选择同一选项重试。', retryAnswers: '点击“发送答复”可重试。', cancel: '取消', question: 'Agent 提问',
  permission: 'Agent 权限请求', native: '此请求需要在终端确认',
  focusTextAnswer: '自己填写', writeAlongsideOptions: '或填写其他答案', writeAnswer: '你的答案', sendAnswers: '发送答复', decline: '拒绝'
}
