import { standardAcpProvider } from '../acp/standard-provider.js'

export const qwenCode = standardAcpProvider({
  id: 'qwen-code', label: 'Qwen Code', executable: 'qwen', args: ['--acp']
})
