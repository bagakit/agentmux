import { standardAcpProvider } from '../acp/standard-provider.js'

export const amp = standardAcpProvider({
  id: 'amp', label: 'Amp (ACP)', executable: 'amp-acp', args: []
})
