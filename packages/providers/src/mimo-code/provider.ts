import { standardAcpProvider } from '../acp/standard-provider.js'

export const mimoCode = standardAcpProvider({
  id: 'mimo-code', label: 'MiMo Code', executable: 'mimo', args: ['acp']
})
