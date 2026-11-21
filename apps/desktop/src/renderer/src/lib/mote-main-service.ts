export function moteMainServicePresentation(status: 'unavailable' | 'unconfirmed', pendingCreation: boolean, issue: string) {
  if (pendingCreation) return { title: '开始请求尚待确认', mode: '原请求和问题都已保留，不会重复创建。', restore: '查看这次开始的进度。', action: 'start' as const, label: '查看开始进度', hint: '写下新的问题，原请求仍留在原处…' }
  if (status === 'unconfirmed') return null
  return { title: '主对话需要接续', mode: issue,
    restore: '可直接发送新消息，系统会核对原会话并接续。原对话和草稿保留，旧消息不会重发。',
    action: 'start' as const, label: '继续新对话', hint: '写下新的问题…' }
}
