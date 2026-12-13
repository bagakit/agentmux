import type { SpaceObjectImageTarget } from '@agentmux/host/object-avatars'
import { SpaceDirectoryImage } from './SpaceDirectoryImage'
import { memo, useEffect, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { SPACE_ICON_CATALOG, type SpaceIconChoice, type SpaceIconTarget } from '../lib/space-object-appearance'
import { isMoteFace, type MoteAvatarImage, type MoteAvatarRef } from '../../../shared/mote-avatars'
import { api } from '../lib/api'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { useAppStore } from '../store'
import { projectMonogram } from '@agentmux/client-ui/project-monogram'
import { MoteIcon } from '@agentmux/client-ui/components/MoteIcon'
import { ProjectIcon } from './ProjectIcon'
import { MoteFace, type MoteExpression } from '@agentmux/client-ui/components/MoteFace'
import { MoteSilhouetteArt, isBuiltinMoteArticulatedLocator } from './MoteSilhouetteArt'
import { MoteIdentityMotion, type MoteIdentityMotionProps } from './MoteIdentityMotion'
import { moteExpression } from '../lib/mote-expression'

const ThemeObjectNotebookIcon = semanticIconComponent('object.notebook')
const ThemeObjectTopicIcon = semanticIconComponent('object.topic')


// Share only live consumers of the same immutable content, not saved identities.
type ActiveAvatarRead = { consumers: number; promise: Promise<MoteAvatarImage>; reported: boolean }
const activeMoteAvatarReads = new Map<string, ActiveAvatarRead>()
function retainMoteAvatarRead(workspaceId: string, topicId: string, fileName: string, objectKey: string) {
  const key = JSON.stringify([workspaceId, topicId, objectKey, fileName])
  const existing = activeMoteAvatarReads.get(key)
  const entry = existing ?? { consumers: 0, reported: false,
    promise: api.scratch.readMoteAvatar(workspaceId, topicId, { kind: 'image', fileName }, objectKey) }
  if (!existing) {
    activeMoteAvatarReads.set(key, entry)
    // A settled failure is not reusable image content. Keep existing readers'
    // issue while letting an explicit re-save or newly opened preview read again.
    void entry.promise.catch(() => { if (activeMoteAvatarReads.get(key) === entry) activeMoteAvatarReads.delete(key) })
  }
  entry.consumers++
  return { entry, release() {
    entry.consumers--
    if (entry.consumers === 0 && activeMoteAvatarReads.get(key) === entry) activeMoteAvatarReads.delete(key)
  } }
}

function MoteAvatar({ kind, workspaceId, topicId, choice, objectKey, active = true }: { kind: SpaceIconTarget['kind']; workspaceId: string; topicId: string; choice: MoteAvatarRef; objectKey: string; active?: boolean }) {
  const [image, setImage] = useState<{ identity: string; url: string } | null>(null)
  const [issue, setIssue] = useState<string | null>(null)
  const fileName = choice.fileName, identity = JSON.stringify([workspaceId, topicId, objectKey])
  useEffect(() => {
    if (!active) return
    let current = true
    setIssue(null)
    const read = retainMoteAvatarRead(workspaceId, topicId, fileName, objectKey)
    void read.entry.promise.then(value => {
      if (current) setImage({ identity, url: value.dataUrl })
    }).catch(cause => {
      if (!current) return
      const message = 'This Mote avatar could not be read. Its saved choice is retained; choose Change avatar, then Save avatar to retry. ' + presentError(cause)
      setIssue(message)
      if (!read.entry.reported) { read.entry.reported = true; useAppStore.getState().reportError(new Error(message)) }
    })
    return () => { current = false; read.release() }
  }, [active, workspaceId, topicId, fileName, identity, objectKey])
  return <span className="project-rail-row__icon space-object-icon" data-space-icon-kind={kind} data-space-icon-source="image"
    data-space-avatar={fileName} title={issue ?? 'Mote avatar'} aria-hidden="true">
    <span className="mote-image-follow">{image?.identity === identity ? <img className="space-object-icon__avatar" src={image.url} alt="" draggable={false} /> : <MoteIcon size={14} />}</span>
  </span>
}

/** One selected asset; Mote expressions use only their caller's exact target, never a directory scan. */
type SpaceObjectIconProps = {
  kind: SpaceIconTarget['kind']; name: string; manualIcon: SpaceIconChoice | null; workspaceId?: string | null
  folderIdentityKey?: string | undefined
  imageTarget?: SpaceObjectImageTarget | undefined
  avatarWorkspaceId?: string | undefined; avatarTopicId?: string | undefined; avatarObjectKey?: string | undefined
  lastActivityAt?: number | null | undefined; visible?: boolean | undefined; readActive?: boolean | undefined; topicGlyph?: boolean
} & MoteIdentityMotionProps
export const SpaceObjectIcon = memo(function SpaceObjectIcon(props: SpaceObjectIconProps) {
  if (props.kind === 'mote' && props.visible === false && !props.moteSessionId) return <SpaceObjectIconContents {...props} expression={moteExpression(undefined, props.moteAvailability ?? 'static', undefined)} />
  return props.kind === 'mote' ? <MoteIdentityMotion moteSessionId={props.moteSessionId} moteHostId={props.moteHostId} moteAvailability={props.moteAvailability} visible={props.visible} motionKey={props.avatarObjectKey}
    className={!isMoteFace(props.manualIcon) && !props.moteSessionId && (!props.moteAvailability || props.moteAvailability === 'static') ? 'project-rail-row__icon' : undefined}>
    {expression => <SpaceObjectIconContents {...props} expression={expression} />}
  </MoteIdentityMotion> : <SpaceObjectIconContents {...props} />
}, (previous, next) => {
  const { imageTarget: a, ...aProps } = previous, { imageTarget: b, ...bProps } = next
  const sameTarget = a === b || Boolean(a && b && a.kind === b.kind && a.objectKey === b.objectKey &&
    (a.kind === 'category' && b.kind === 'category' ? a.categoryId === b.categoryId
      : a.kind === 'topic' && b.kind === 'topic' && a.workspaceId === b.workspaceId && a.topicId === b.topicId))
  return sameTarget && Object.keys(aProps).length === Object.keys(bProps).length &&
    (Object.keys(aProps) as Array<keyof typeof aProps>).every(key => Object.is(aProps[key], bProps[key]))
})
function SpaceObjectIconContents({ kind, name, manualIcon, workspaceId, folderIdentityKey, lastActivityAt, visible, readActive = true, topicGlyph = false, avatarWorkspaceId, avatarTopicId, avatarObjectKey, imageTarget, expression }: SpaceObjectIconProps & { expression?: MoteExpression }) {
  const FallbackIcon = kind === 'topic' ? ThemeObjectTopicIcon : ThemeObjectNotebookIcon
  if (isMoteFace(manualIcon)) return <span className="project-rail-row__icon space-object-icon" data-space-icon-kind={kind} data-space-icon-source="face" aria-hidden="true">
    {kind === 'mote' ? <MoteFace face={manualIcon} expression={expression} /> : <FallbackIcon size={14} />}
  </span>
  if (manualIcon && typeof manualIcon === 'object') {
    if (kind === 'mote' && manualIcon.kind === 'series' && isBuiltinMoteArticulatedLocator(manualIcon.source)) {
      return <span className="project-rail-row__icon space-object-icon" data-space-icon-kind={kind} data-space-icon-source="silhouette"
        data-space-silhouette={manualIcon.source.entryId} title="Mote avatar" aria-hidden="true">
        <MoteSilhouetteArt id={manualIcon.source.entryId} expression={expression}
          parameters={manualIcon.parameters.kind === 'image' ? manualIcon.parameters : undefined}
          interactive={visible !== false} />
      </span>
    }
    const image = manualIcon.kind === 'series' ? manualIcon.image : manualIcon
    if (imageTarget) return <SpaceDirectoryImage target={imageTarget} choice={image} fallback={<FallbackIcon size={14} />} />
    if (!avatarWorkspaceId || !avatarTopicId || !avatarObjectKey) return <span className="space-object-icon" data-space-icon-kind={kind} data-space-icon-source="image" title="Saved avatar target is unavailable" aria-hidden="true"><MoteIcon size={14} /></span>
    return <MoteAvatar kind={kind} workspaceId={avatarWorkspaceId} topicId={avatarTopicId} choice={image} objectKey={avatarObjectKey} active={readActive} />
  }
  if (manualIcon !== null) {
    const { Icon, label } = SPACE_ICON_CATALOG[manualIcon]
    return <span className="project-rail-row__icon space-object-icon" data-space-icon-kind={kind} data-space-icon-source="manual"
      data-space-icon={manualIcon} title={`Icon · ${label}`} aria-hidden="true"><Icon size={14} /></span>
  }
  if (kind === 'folder') {
    if (workspaceId !== null && !workspaceId) throw new Error('Automatic Folder icons require their registered Workspace.')
    return <ProjectIcon workspaceId={workspaceId} name={name} folderIdentityKey={folderIdentityKey} lastActivityAt={lastActivityAt} visible={visible} />
  }
  if (imageTarget) return <SpaceDirectoryImage target={imageTarget} choice={null}
    emptyIcon={kind === 'category' && folderIdentityKey
      ? <ProjectIcon workspaceId={null} name={name} folderIdentityKey={folderIdentityKey} lastActivityAt={lastActivityAt} visible={visible} />
      : null}
    fallback={kind === 'topic' && !topicGlyph && projectMonogram(name) ? <span>{projectMonogram(name)}</span> : <FallbackIcon size={14} />} />
  const monogram = kind === 'topic' && !topicGlyph ? projectMonogram(name) : ''
  return <span className="project-rail-row__icon space-object-icon" data-space-icon-kind={kind} data-space-icon-source="automatic"
    {...(monogram ? { 'data-monogram': '' } : {})} title={kind === 'mote' ? 'Mote' : kind === 'category' ? 'Project' : 'Topic'} aria-hidden="true">
    {kind === 'mote' ? <MoteIcon size={14} interactive={visible !== false} data-mote-icon-source="automatic" /> : monogram ? <span>{monogram}</span> : <FallbackIcon size={14} />}
  </span>
}
