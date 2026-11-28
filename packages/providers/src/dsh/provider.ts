import { standardAcpProvider } from '../acp/standard-provider.js'

export const { provider: dshProvider, acp: dshAcp } = standardAcpProvider({
  id: 'dsh', label: 'DeepSeek Harness', executable: 'dsh', args: ['--profile', 'acp']
})
