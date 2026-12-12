import { useContext } from 'react'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { openTopicDirectory } from '../../lib/topic-directory-navigation'
import { useAppStore } from '../../store'
import { WindowSidebarLayoutContext } from '../TopRowChrome'
import type { SettingsPaneProps } from './settings-catalog'

const TopicIcon = semanticIconComponent('object.topic')
const SpaceIcon = semanticIconComponent('navigation.space')

export function TopicDirectoryAction({ config, onClose, destination = false }: Pick<SettingsPaneProps, 'config' | 'onClose'> & { destination?: boolean }) {
  const sidebars = useContext(WindowSidebarLayoutContext)
  const workspace = config.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID)
  const label = workspace ? 'Open Topic directory' : 'Open Space'
  const Icon = workspace ? TopicIcon : SpaceIcon
  const description = workspace ? 'Manage categories, discussions and knowledge.' : 'The Topic directory is unavailable. Continue in your current workspace.'
  return <>
    {!workspace && !destination ? <p className="settings-workflows__note" role="status">{description}</p> : null}
    <button type="button" className={destination ? undefined : 'small-button'} data-workflows-manage={destination ? 'topics' : undefined}
      data-open-topic-directory={workspace ? '' : undefined} onClick={() => {
        onClose()
        const { reportError, setMainSurface } = useAppStore.getState()
        if (workspace) void openTopicDirectory(workspace, 'topics', undefined, sidebars?.revealTools).catch(reportError)
        else setMainSurface('workbench')
      }}>
      {destination ? <><Icon size={17} aria-hidden="true" /><span><strong>{label}</strong><small>{description}</small></span></> : label}
    </button>
  </>
}
