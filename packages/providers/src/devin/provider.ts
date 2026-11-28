import { standardAcpProvider } from '../acp/standard-provider.js'

export const devin = standardAcpProvider({
  id: 'devin', label: 'Devin', executable: 'devin', args: ['acp']
})
