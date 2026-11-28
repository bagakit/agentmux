import { AgentMarkdown } from '@agentmux/client-ui/components/AgentMarkdown'
import { AGENT_EXECUTION_GUIDE } from '@agentmux/core/agent-execution-guide'
import { AmuxProtocolReference } from './AmuxProtocolReference'
import { CliReference } from './CliReference'
import type { DocumentationTarget } from './DocumentationNavigation'

export function DocumentationContent({ target, commands }: { target: DocumentationTarget; commands?: boolean }) {
  return target === 'remote-execution'
    ? <div className="documentation-guide"><AgentMarkdown content={AGENT_EXECUTION_GUIDE} documentMode readOnly visible /></div>
    : <>
      <div className="documentation-protocols" hidden={commands}><AmuxProtocolReference active={!commands} /></div>
      {commands && <CliReference />}
    </>
}
