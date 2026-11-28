import { standardAcpProvider } from '../acp/standard-provider.js'

export const minimaxCode = standardAcpProvider({
  id: 'minimax-code', label: 'MiniMax Code', executable: 'code-acp', args: ['acp']
})
