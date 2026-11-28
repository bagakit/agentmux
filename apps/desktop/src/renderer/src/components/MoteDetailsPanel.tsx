import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { Button } from '@agentmux/client-ui/components/Button'
import { Notice } from '@agentmux/client-ui/components/Notice'
import { TopicKnowledgePanel } from './TopicKnowledgePanel'
import { MoteQuickMode, MoteQuickModeDialog } from './MoteQuickMode'
import { useMoteSpace } from './MoteSpaceFrame'
import { MoteDiscussions } from './MoteDiscussions'
import { MoteConnectionIdentity } from './MoteConnectionIdentity'
import { MotePrivateChat } from './MotePrivateChat'
import { MOTE_QUICK_MODE_PATH, TOPIC_AGENT_INSTRUCTIONS_PATH, MOTE_MEMORY_PATH, MOTE_SOUL_PATH } from '@agentmux/host/mote-model'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { TextInput } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useShallow } from 'zustand/react/shallow'
import { AgentMarkdown } from '@agentmux/client-ui/components/AgentMarkdown'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { MoteWorkfaceScope } from '../lib/mote-workface'
import type { WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { topicSpaceIconTarget, type SpaceIconTarget } from '../lib/space-object-appearance'
import { documentKey } from '../lib/workbench-tabs'
import { listMoteMaterials, readMoteMaterial, readMoteBehavior, type SavedMoteBehavior } from '../lib/mote-cooperation'
import type { FileDirectoryEntry } from '@agentmux/core/files'
import { MOTE_BEHAVIOR_AXES, MOTE_BEHAVIOR_PATH } from '../lib/mote-behavior'
import { MoteBehaviorDialog } from './MoteBehaviorDialog'
import { useAppStore } from '../store'
import { SpaceObjectIcon } from './SpaceObjectIcon'
import { SpaceIconPicker } from './SpaceIconPicker'
import { MoteRenameDialog } from './MoteRenameDialog'
import { MoteProfileDialog } from './MoteProfileDialog'
import { MoteIdeaControls, MoteIdeaFeedbackControl } from './MoteIdeaControls'
import { MoteFirstCooperation } from './MoteFirstCooperation'
import { MoteCurrentWork } from './MoteCurrentWork'
import { MoteMemory } from './MoteMemory'
import { SurfaceModeSwitch } from './SurfaceModeSwitch'
import { MoteCalendar } from './MoteCalendar'
import { MoteUpcoming } from './MoteUpcoming'
import { useSpaceContentPresentation } from '../lib/space-content-presentation'

const ThemeNavigationForwardIcon = semanticIconComponent('navigation.forward')
const AvatarImage = semanticIconComponent('object.image')
const ThemeFileTextIcon = semanticIconComponent('file.text')
const ThemeActionCreateNoteIcon = semanticIconComponent('action.create-note')
const ThemeNavigationDownIcon = semanticIconComponent('navigation.down')
const ThemeSearchIcon = semanticIconComponent('action.search')
const ThemeBackIcon = semanticIconComponent('navigation.back')
const ThemeIdeaIcon = semanticIconComponent('object.idea')
const ThemeSettingsIcon = semanticIconComponent('object.settings')
const ThemeConnectionIcon = semanticIconComponent('object.agent-messaging')


type MoteSection = 'profile' | 'ideas' | 'calendar'
type ProfileSettingsEntry = 'settings' | 'priority' | 'care'

/** Object content in the shared tools frame. Files and conversations keep their original owners. */
export function MoteDetailsPanel({ scope, reference, onOpenPath, onCreateNote, active = true }: {
  scope: MoteWorkfaceScope; reference?: WorkbenchProjectionSelection | null | undefined; active?: boolean
  onOpenPath(path: string): Promise<unknown>; onCreateNote?: (() => void) | undefined
}) {
  const [localSection, setLocalSection] = useState<MoteSection>('profile')
  const frame = useMoteSpace()
  const presentation = useSpaceContentPresentation()
  const space = presentation && frame?.topicId === scope.topic.id ? frame : null
  const showDiscussionDirectory = space?.section === 'discussion'
  const discussion = showDiscussionDirectory || space?.section === 'threads'
  const section = space && space.section !== 'discussion' && space.section !== 'threads' ? space.section : localSection
  const setSection = (next: MoteSection) => { setLocalSection(next); space?.select(next) }
  const [profileOpen, setProfileOpen] = useState(false)
  const profileInvoker = useRef<HTMLButtonElement | null>(null)
  const [calendarRequest, setCalendarRequest] = useState<{ scheduleId: string }>()
  const showCalendar = (scheduleId?: string) => {
    if (scheduleId) setCalendarRequest({ scheduleId })
    setSection('calendar')
  }
  const contentSection = useRef<Exclude<MoteSection, 'calendar'>>('profile')
  if (section !== 'calendar') contentSection.current = section
  const [rename, setRename] = useState<Pick<MoteWorkfaceScope, 'topic' | 'workspace'> | null>(null)
  const [avatar, setAvatar] = useState<SpaceIconTarget | null>(null)
  const renameInvoker = useRef<{ node: HTMLButtonElement; key: string } | null>(null)
  const avatarInvoker = useRef<{ node: HTMLButtonElement; key: string } | null>(null)
  const bindings = useAppStore(state => state.spaceZoneBindings)
  const iconTarget = useMemo(() => topicSpaceIconTarget(scope.workspace, scope.topic, bindings), [scope.workspace, scope.topic, bindings])
  const icon = useAppStore(state => iconTarget ? state.spaceObjectIcons[iconTarget.key] ?? null : null)
  const returnFocus = (invoker: { node: HTMLButtonElement; key: string } | null) =>
    iconTarget && invoker?.key === iconTarget.key && invoker.node.isConnected ? invoker.node : null
  const profile = (personality: ReactNode, settingsEntry: ReactNode) => <section className="mote-details__profile" aria-label="Mote identity">
      <header className="mote-details__identity">
        <IconButton type="button" className="mote-details__avatar" aria-label="Change Mote avatar" title="Change Mote avatar" aria-haspopup="dialog" onClick={event => {
          if (!iconTarget) { useAppStore.getState().reportError(new Error('The original avatar identity is unconfirmed. Its existing appearance and workface are kept; repair the same directory record.')); return }
          avatarInvoker.current = { node: event.currentTarget, key: iconTarget.key }
          setAvatar({ ...iconTarget, name: scope.topic.title })
        }}>
          <SpaceObjectIcon kind="mote" name={scope.topic.title} manualIcon={icon} avatarObjectKey={iconTarget?.key}
            avatarWorkspaceId={iconTarget?.avatarTarget?.workspaceId ?? scope.workspace.id} avatarTopicId={iconTarget?.avatarTarget?.topicId ?? scope.topic.id}
            visible={active && !discussion && section === 'profile'} />
          <span className="mote-details__avatar-edit" aria-hidden="true"><AvatarImage size={12} /></span>
        </IconButton>
        <div className="mote-details__name">
          <MoteProfileName title={scope.topic.title} />
          <button type="button" className="mote-details__rename" aria-label="Rename Mote" aria-haspopup="dialog" onClick={event => {
            renameInvoker.current = { node: event.currentTarget, key: scope.topic.id }
            setRename({ topic: { ...scope.topic }, workspace: { ...scope.workspace } })
          }}>Rename</button>
        </div>
      </header>
      {scope.topic.summary ? <MoteProfileIntroduction summary={scope.topic.summary} /> : null}
      <div className="mote-details__identity-actions">
        <button type="button" className="mote-details__edit-profile" aria-haspopup="dialog"
          onClick={event => { profileInvoker.current = event.currentTarget; setProfileOpen(true) }}>Edit profile</button>
        {settingsEntry}
      </div>
      {personality}
    </section>
  return <section className="mote-details" data-mote-details={scope.topic.id} data-section={space?.section ?? section} data-shared-navigation={space ? 'true' : undefined}>
    {!space ? <div className="mote-details__navigation-bar">{section !== 'profile' ? <strong className="mote-space-frame__name" title={scope.topic.title}>{scope.topic.title}</strong> : null}<SurfaceModeSwitch value={section} active={active} ariaLabel="Mote details"
      options={[{ value: 'profile', label: 'Profile' }, { value: 'ideas', label: 'Ideas' }, { value: 'calendar', label: 'Calendar' }]} onChange={setSection} />
    </div> : null}
    {profileOpen ? <MoteProfileDialog key={JSON.stringify([scope.workspace.hostId, scope.workspace.id, scope.topic.id, scope.rootPath])} scope={scope} reference={reference} onOpenPath={onOpenPath}
      onClose={() => setProfileOpen(false)}
      returnFocus={() => profileInvoker.current?.isConnected && !profileInvoker.current.closest('[hidden], [inert]') ? profileInvoker.current : null} /> : null}
    <div className="mote-details__main">
    {space ? <div className="mote-details__discussion-directory" hidden={!showDiscussionDirectory}>
      <MoteDiscussions scope={scope} active={active && showDiscussionDirectory} />
    </div> : null}
    <div className="mote-details__mode" hidden={discussion || section === 'calendar'}>
    <MoteContent key={JSON.stringify([scope.workspace.id, scope.workspace.hostId, scope.workspace.path, scope.topic.id, scope.topic.directoryPath, scope.rootPath])}
      scope={scope} reference={reference} profile={profile} active={active && !discussion && section !== 'calendar'} section={contentSection.current} sharedQuestion={!!space}
      onShowIdeas={() => setSection('ideas')} onShowCalendar={showCalendar} onOpenPath={onOpenPath} onCreateNote={onCreateNote} />
    </div>
    <div className="mote-details__mode" hidden={discussion || section !== 'calendar'}>
      <MoteCalendar key={JSON.stringify([scope.workspace.id, scope.workspace.hostId, scope.workspace.path, scope.topic.id])} scope={scope} reference={reference} active={active && !discussion && section === 'calendar'} openRequest={calendarRequest} />
    </div>
    </div>
    <MoteRenameDialog target={rename} onClose={() => setRename(null)}
      returnFocus={() => renameInvoker.current?.key === scope.topic.id && renameInvoker.current.node.isConnected && !renameInvoker.current.node.closest('[hidden], [inert]') ? renameInvoker.current.node : null} />
    <SpaceIconPicker target={avatar} onClose={() => setAvatar(null)} returnFocus={() => returnFocus(avatarInvoker.current)} />
  </section>
}

function useProfileDisclosure<T extends HTMLElement>(text: string) {
  const id = useId()
  const element = useRef<T | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [overflows, setOverflows] = useState(false)
  useLayoutEffect(() => {
    const node = element.current
    if (!node || expanded) return
    const measure = () => setOverflows(node.scrollHeight > node.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [text, expanded])
  return { id, element, expanded, showToggle: overflows || expanded, toggle: () => setExpanded(value => !value) }
}

function MoteProfileName({ title }: { title: string }) {
  const { id, element, expanded, showToggle, toggle } = useProfileDisclosure<HTMLHeadingElement>(title)
  const label = expanded ? 'Hide full Mote name' : 'Show full Mote name'
  return <div className="mote-details__title">
    <h2 id={id} ref={element} data-expanded={expanded} title={title}><strong>{title}</strong></h2>
    {showToggle ? <IconButton type="button" aria-controls={id} aria-expanded={expanded} aria-label={label} title={label} onClick={toggle}>
      <ThemeNavigationDownIcon size={13} aria-hidden />
    </IconButton> : null}
  </div>
}

function MoteProfileIntroduction({ summary }: { summary: string }) {
  const { id, element, expanded, showToggle, toggle } = useProfileDisclosure<HTMLParagraphElement>(summary)
  return <div className="mote-details__introduction">
    <p id={id} ref={element} data-expanded={expanded}>{summary}</p>
    {showToggle ? <button type="button" aria-controls={id} aria-expanded={expanded} onClick={toggle}>{expanded ? 'Show less' : 'Read more'}</button> : null}
  </div>
}

function MoteContent({ scope, reference, profile, section, onShowIdeas, onShowCalendar, onOpenPath, onCreateNote, active, sharedQuestion }: {
  scope: MoteWorkfaceScope; reference?: WorkbenchProjectionSelection | null | undefined; section: Exclude<MoteSection, 'calendar'>; active: boolean; sharedQuestion: boolean; onShowIdeas(): void; onShowCalendar(scheduleId?: string): void
  profile(personality: ReactNode, settingsEntry: ReactNode): ReactNode
  onOpenPath(path: string): Promise<unknown>; onCreateNote?: (() => void) | undefined
}) {
  const content = useRef<HTMLDivElement>(null)
  const readingPositions = useRef({ profile: 0, ideas: 0 })
  useLayoutEffect(() => {
    const surface = content.current
    if (surface) surface.scrollTop = readingPositions.current[section]
  }, [section])
  const revision = useMoteFileRevision(scope.workspace.id, active)
  const [directory, setDirectory] = useState<{ entries: FileDirectoryEntry[]; status: 'loading' | 'complete' | 'unconfirmed'; issue?: string }>({ entries: [], status: 'loading' })
  const [directoryAttempt, setDirectoryAttempt] = useState(0)
  const directoryRequest = useMemo(() => ({}), [revision, directoryAttempt])
  const currentDirectory = useRef<object | null>(directoryRequest)
  currentDirectory.current = directoryRequest
  const admittedDirectory = useRef<object | null>(null)
  useEffect(() => () => { currentDirectory.current = null; admittedDirectory.current = null }, [])
  useEffect(() => {
    currentDirectory.current = directoryRequest
    if (!active || admittedDirectory.current === directoryRequest) return
    admittedDirectory.current = directoryRequest
    setDirectory(previous => ({ ...previous, status: 'loading' }))
    void listMoteMaterials(scope).then(({ result }) => {
      if (currentDirectory.current !== directoryRequest) return
      if (result.status !== 'directory-listed') {
        setDirectory(previous => ({ ...previous, status: 'unconfirmed',
          issue: result.status === 'unknown' ? result.message : 'The original directory listing is unavailable.' }))
      } else if (result.complete) {
        setDirectory({ entries: result.entries, status: 'complete' })
      } else {
        setDirectory(previous => ({ entries: [...new Map([...previous.entries, ...result.entries].map(entry => [entry.path, entry])).values()],
          status: 'unconfirmed', issue: 'The original folder returned a partial list.' }))
      }
    }).catch(error => {
      if (currentDirectory.current === directoryRequest) setDirectory(previous => ({ ...previous, status: 'unconfirmed', issue: presentError(error) }))
    })
  }, [active, directoryRequest])
  const [selected, setSelected] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const [knowledgeOpen, setKnowledgeOpen] = useState(false)
  const [reading, setReading] = useState(false)
  const [preferencesOpen, setPreferencesOpen] = useState(false)
  const noteList = useRef<HTMLDivElement>(null)
  const readerTitle = useRef<HTMLHeadingElement>(null)
  const readerFocus = useRef(false), listFocus = useRef(false)
  const [note, setNote] = useState<{ path: string; content: string; revision: string } | null>(null)
  const [issue, setIssue] = useState<string | null>(null), [loading, setLoading] = useState(false), [attempt, setAttempt] = useState(0)
  const [behaviorOpen, setBehaviorOpen] = useState(false)
  const behaviorInvoker = useRef<HTMLElement | null>(null)
  const [settingsEntry, setSettingsEntry] = useState<ProfileSettingsEntry | null>(null)
  const settingsInvoker = useRef<HTMLButtonElement | null>(null)
  const openSettings = (entry: ProfileSettingsEntry, button: HTMLButtonElement) => {
    settingsInvoker.current = button
    setSettingsEntry(entry)
  }
  useEffect(() => { setBehaviorOpen(false) }, [section])
  const noteRequest = useMemo(() => ({}), [scope.workspace.id, selected, attempt, revision])
  const currentNote = useRef<object | null>(noteRequest); currentNote.current = noteRequest
  const admittedNote = useRef<object | null>(null)
  useEffect(() => () => { currentNote.current = null }, [])
  useEffect(() => {
    currentNote.current = noteRequest
    if (!active || !selected || section !== 'ideas' || admittedNote.current === noteRequest) return
    admittedNote.current = noteRequest; setLoading(true); setIssue(null)
    void readMoteMaterial(scope, selected).then(observation => {
      if (currentNote.current !== noteRequest) return
      const result = observation.result
      if (result.status === 'read') setNote({ path: selected, content: result.document.content, revision: result.document.revision })
      else setIssue(result.status === 'unknown' || result.status === 'error' ? result.message : result.status === 'deleted'
        ? 'The original file is no longer present. Any last confirmed content is kept below; inspect its folder.'
        : result.status === 'directory' ? 'This is a directory. Inspect it in the original file tree.'
        : 'The original file contains binary data. Open its file to inspect it.')
    }).catch(error => { if (currentNote.current === noteRequest) setIssue(presentError(error)) })
      .finally(() => { if (currentNote.current === noteRequest) setLoading(false) })
  }, [active, noteRequest, section])
  const notes = directory.entries.filter(entry => !entry.isDirectory && /\.(md|txt)$/i.test(entry.name) && ![MOTE_SOUL_PATH, MOTE_BEHAVIOR_PATH, MOTE_QUICK_MODE_PATH, TOPIC_AGENT_INSTRUCTIONS_PATH, MOTE_MEMORY_PATH, 'topic.md'].includes(entry.name))
  const recent = notes.filter(entry => typeof entry.mtimeMs === 'number' && Number.isFinite(entry.mtimeMs))
    .sort((a, b) => b.mtimeMs! - a.mtimeMs!).slice(0, 3)
  const emptyIdeas = directory.status === 'complete' && notes.length === 0
  const unknownIdeaOrder = directory.status === 'complete' && notes.some(entry => typeof entry.mtimeMs !== 'number' || !Number.isFinite(entry.mtimeMs))
  const filteredNotes = notes.filter(entry => entry.name.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()))
  const profileActive = active && section === 'profile'
  const ideasActive = active && section === 'ideas'
  function selectNote(path: string) {
    readerFocus.current = true
    setSelected(path); setReading(true)
    onShowIdeas()
  }
  useLayoutEffect(() => {
    if (!ideasActive) return
    if (reading && readerFocus.current) {
      readerFocus.current = false
      if (content.current) content.current.scrollTop = 0
      readerTitle.current?.focus({ preventScroll: true })
    }
    if (!reading && listFocus.current) {
      listFocus.current = false
      const list = noteList.current
      const target = list?.querySelector<HTMLButtonElement>('[aria-pressed="true"]') ?? list?.parentElement?.querySelector<HTMLInputElement>('[aria-label="Find a note"]')
      target?.focus({ preventScroll: true })
    }
  }, [ideasActive, reading, selected])
  const notesIssue = <>
    {directory.status === 'unconfirmed' ? <Notice className="mote-ideas__service" messageRole="status" tone="unknown" heading="Notes are unconfirmed"
      actions={<Button type="button" onClick={() => setDirectoryAttempt(value => value + 1)}>Retry notes</Button>}>
      <p>{directory.issue}</p>
    </Notice> : null}
    {directory.status === 'loading' ? <p role="status" className="mote-details__hint">Reading notes…</p> : null}
  </>
  return <div ref={content} className="mote-details__content" role="tabpanel" aria-label={section === 'profile' ? 'Mote profile' : 'Mote ideas'}
    onScroll={event => { if (active) readingPositions.current[section] = event.currentTarget.scrollTop }}>
    <div className="mote-profile" hidden={section !== 'profile'}>
      {profile(<MoteBehaviorSummary scope={scope} active={profileActive} onOpenPath={onOpenPath}
        onEdit={button => { behaviorInvoker.current = button; setBehaviorOpen(true) }} />,
        <button type="button" aria-label="Mote settings" aria-haspopup="dialog" data-mote-settings-entry="settings"
          onClick={event => openSettings('settings', event.currentTarget)}>
          <ThemeSettingsIcon size={14} aria-hidden />Mote settings
        </button>)}
      <div className="mote-profile__activity">
        <div className="mote-profile__work" role="group" aria-label="Work with this Mote">
          {sharedQuestion ? <MoteDiscussions scope={scope} active={profileActive} limit={3} /> : null}
          <MoteCurrentWork scope={scope} reference={reference} active={profileActive} />
          <MoteUpcoming scope={scope} active={profileActive} onOpenCalendar={onShowCalendar} />
          <section className="mote-details__recent" aria-label={recent.length ? 'Recent ideas' : 'Ideas'}>
            <button type="button" className="mote-details__navigation" aria-label="View ideas and saved materials" onClick={onShowIdeas}>
              <span><ThemeIdeaIcon size={15} aria-hidden />{recent.length ? 'Recent ideas' : 'Ideas'}</span><ThemeNavigationForwardIcon size={14} aria-hidden />
            </button>
            {notesIssue}
            {unknownIdeaOrder ? <p className="mote-details__hint">{recent.length ? 'Some update dates are unconfirmed.' : 'Update dates are unconfirmed.'} All notes remain in Ideas.</p> : null}
            {recent.length ? <div className="mote-details__notes">{recent.map(entry => <button type="button" key={entry.path} className="mote-details__note" onClick={() => selectNote(entry.path)}>
              <ThemeFileTextIcon size={15} aria-hidden /><span>{entry.name.replace(/\.(md|txt)$/i, '')}</span><ThemeNavigationForwardIcon size={12} aria-hidden />
            </button>)}</div> : null}
          </section>
        </div>
        {!sharedQuestion ? <section className="mote-profile__start" aria-label="Work together">
          <MoteFirstCooperation scope={scope} reference={reference} disclosure />
        </section> : null}
        <div className="mote-profile__about" role="group" aria-label="Memory and cooperation">
          <MoteMemory scope={scope} active={profileActive} onOpenPath={onOpenPath} />
          <MoteQuickMode scope={scope} active={profileActive} onEdit={openSettings} onOpenPath={onOpenPath} />
          <details className="mote-profile__preferences" onToggle={event => setPreferencesOpen(event.currentTarget.open)}>
            <summary><ThemeConnectionIcon size={15} aria-hidden /><span>Connections</span><ThemeNavigationDownIcon size={14} aria-hidden /></summary>
            <MotePrivateChat scope={scope} active={profileActive && preferencesOpen} reference={reference} onOpenPath={onOpenPath} />
            <MoteConnectionIdentity key={JSON.stringify([scope.workspace.id, scope.workspace.hostId, scope.topic.id])} scope={scope} active={profileActive && preferencesOpen} />
          </details>
        </div>
      </div>
      {settingsEntry ? <MoteQuickModeDialog key={JSON.stringify([scope.workspace.hostId, scope.workspace.id, scope.topic.id, scope.rootPath])}
        scope={scope} reference={reference} onOpenPath={onOpenPath} focusHeartbeat={settingsEntry === 'care'} expandPriority={settingsEntry === 'priority'}
        onClose={() => setSettingsEntry(null)}
        returnFocus={() => settingsInvoker.current?.isConnected && !settingsInvoker.current.closest('[hidden], [inert]') ? settingsInvoker.current : null} /> : null}
      {behaviorOpen ? <MoteBehaviorDialog scope={scope} reference={reference} onOpenPath={onOpenPath}
        onClose={() => setBehaviorOpen(false)}
        returnFocus={() => behaviorInvoker.current?.isConnected && !behaviorInvoker.current.closest('[hidden], [inert]') ? behaviorInvoker.current : null} /> : null}
    </div>
    <div className="mote-details__ideas" hidden={section !== 'ideas'} data-reading={reading}>
      <div className="mote-ideas__tools">
        <div className="mote-ideas__request"><MoteIdeaControls scope={scope} reference={reference} material={note?.path === selected && !issue && !loading ? note : null} onOpenPath={onOpenPath} active={ideasActive} /></div>
        <details className="mote-ideas__knowledge" onToggle={event => setKnowledgeOpen(event.currentTarget.open)}>
          <summary><ThemeSearchIcon size={14} /><span>Knowledge &amp; sources</span><ThemeNavigationDownIcon size={14} /></summary>
          {knowledgeOpen ? <TopicKnowledgePanel workspace={scope.workspace} topic={scope.topic} active={ideasActive && knowledgeOpen} /> : null}
        </details>
      </div>
      <div className="mote-ideas__browser" data-empty={!notes.length && !selected ? 'true' : undefined}>
      <aside className="mote-ideas__library" aria-label="Saved notes">
      <header className="mote-ideas__heading"><h3>Notes{directory.status === 'complete' ? <small>{filter ? filteredNotes.length + ' / ' : ''}{notes.length}</small> : null}</h3>
        {onCreateNote ? <Button type="button" onClick={onCreateNote}><ThemeActionCreateNoteIcon size={14} /> New note</Button> : null}</header>
      <label className="mote-ideas__search"><ThemeSearchIcon size={14} /><TextInput type="search" aria-label="Find a note" placeholder="Find a note…" value={filter} onChange={event => setFilter(event.target.value)} /></label>
      {notesIssue}
      {emptyIdeas ? <div className="mote-ideas__empty"><ThemeIdeaIcon size={20} /><strong>No notes yet</strong><p>Save an idea here for future work with {scope.topic.title}.</p></div> : null}
      {notes.length > 0 && !filteredNotes.length ? <div className="mote-ideas__empty"><p>{directory.status === 'complete' ? 'No notes match this search.' : 'No match in the current list.'}</p><Button type="button" aria-label="Clear note filter" onClick={() => setFilter('')}>Clear search</Button></div> : null}
      <div ref={noteList} className="mote-details__notes">{filteredNotes.map(entry => <button type="button" key={entry.path} aria-pressed={selected === entry.path}
        className="mote-details__note" onClick={() => selectNote(entry.path)}><ThemeFileTextIcon size={15} /><span>{entry.name.replace(/\.(md|txt)$/i, '')}<small>{typeof entry.mtimeMs === 'number' && Number.isFinite(entry.mtimeMs) ? new Date(entry.mtimeMs).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : 'Saved note'}</small></span><ThemeNavigationForwardIcon size={12} /></button>)}</div>
      </aside>
      {selected ? <section className="mote-details__preview" aria-label="Selected note">
        <button type="button" className="mote-ideas__back" aria-label="Back to notes" onClick={() => {
          listFocus.current = true
          setReading(false)
        }}><ThemeBackIcon size={14} />All notes</button>
        <div className="mote-ideas__reader-heading"><h4 ref={readerTitle} tabIndex={-1}>{selected.split('/').at(-1)?.replace(/\.(md|txt)$/i, '')}</h4><Button type="button" onClick={() => void onOpenPath(selected)}>Open file</Button></div>
        {loading ? <p role="status">Reading note…</p> : null}
        {issue ? <div role="status" className="mote-details__issue">{issue}<Button type="button" onClick={() => setAttempt(value => value + 1)}>Retry</Button></div> : null}
        {ideasActive && note?.path === selected ? <><p className="mote-details__hint mote-ideas__saved" title={note.revision}>{issue || loading ? 'Last confirmed saved content' : 'Read from the saved file'}</p><AgentMarkdown content={note.content} className="mote-details__prose" workspaceRoot={scope.workspace.path}
          sourcePath={selected} openWorkspaceFile={path => { void onOpenPath(path) }} /></> : null}
        {note?.path === selected && !issue && !loading ? <MoteIdeaFeedbackControl key={JSON.stringify([note.path, note.revision])} scope={scope} material={note} onOpenPath={onOpenPath} /> : null}
        <details className="mote-ideas__source"><summary>Source &amp; saved version<ThemeNavigationDownIcon size={12} /></summary>
          <p className="mote-details__hint mote-details__source">{scope.topic.title} · {selected}</p>
          <p className="mote-details__hint">Source and scope are available when recorded in this file. Agent use is not confirmed.</p>
          {note?.path === selected ? <code>{note.revision}</code> : null}
          <Button type="button" onClick={() => void onOpenPath(selected)}>Correct or remove a detail in editor</Button>
          <p className="mote-details__hint">Edit only what should change, then Save. File changes keep the original conversations and existing Session context.</p>
        </details>
      </section> : notes.length > 0 ? <div className="mote-ideas__welcome"><ThemeFileTextIcon size={24} /><h4>Select a note to read</h4></div> : null}
      </div>

    </div>
  </div>
}

/** Confirmed summary is derived only from the current original saved file, never a local form. */
function MoteBehaviorSummary({ scope, onEdit, onOpenPath, active }: {
  scope: MoteWorkfaceScope; active: boolean; onEdit(button: HTMLButtonElement): void; onOpenPath(path: string): Promise<unknown>
}) {
  const heading = useId()
  const key = documentKey(scope.workspace.id, scope.rootPath + '/' + MOTE_BEHAVIOR_PATH)
  const soulKey = documentKey(scope.workspace.id, scope.rootPath + '/' + MOTE_SOUL_PATH)
  const snapshot = () => {
    const state = useAppStore.getState()
    return { revision: state.workspaceFileRevisions[scope.workspace.id] ?? 0,
      documentIssue: state.documentIssues[key]?.kind, soulIssue: state.documentIssues[soulKey]?.kind, savedRevision: state.documents[key]?.revision }
  }
  const observed = useAppStore(useShallow(state => active ? {
    revision: state.workspaceFileRevisions[scope.workspace.id] ?? 0,
    documentIssue: state.documentIssues[key]?.kind, soulIssue: state.documentIssues[soulKey]?.kind, savedRevision: state.documents[key]?.revision
  } : null))
  const retained = useRef(observed ?? snapshot())
  if (observed !== null) retained.current = observed
  const { revision, documentIssue, soulIssue, savedRevision } = retained.current
  const [saved, setSaved] = useState<SavedMoteBehavior | null>(null)
  const [issue, setIssue] = useState<string | null>(null), [loading, setLoading] = useState(false), [attempt, setAttempt] = useState(0)
  const [soulOpen, setSoulOpen] = useState(false)
  const [soul, setSoul] = useState<string | null>(null), [soulReadIssue, setSoulReadIssue] = useState<string | null>(null)
  const request = useMemo(() => ({}), [revision, attempt, documentIssue, soulIssue, savedRevision])
  const current = useRef<object | null>(request); current.current = request
  const admitted = useRef<object | null>(null)
  useEffect(() => () => { current.current = null }, [])
  useEffect(() => {
    current.current = request
    if (!active || admitted.current === request) return
    admitted.current = request; setLoading(true); setIssue(null)
    void readMoteBehavior(scope).then(source => {
      if (current.current !== request) return
      setSaved(source); setIssue(source.issue)
    }).catch(cause => { if (current.current === request) setIssue(presentError(cause)) })
      .finally(() => { if (current.current === request) setLoading(false) })
  }, [active, request])
  useEffect(() => {
    if (!active || !soulOpen) return
    let live = true; setSoulReadIssue(null)
    void readMoteMaterial(scope, scope.rootPath + '/' + MOTE_SOUL_PATH).then(read => {
      if (!live) return
      if (read.result.status === 'read') setSoul(read.result.document.content)
      else setSoulReadIssue('The original SOUL read is unconfirmed. Open the file to inspect it.')
    }).catch(cause => { if (live) setSoulReadIssue(presentError(cause)) })
    return () => { live = false }
  }, [active, soulOpen, revision, soulIssue])
  const observationCurrent = admitted.current === request && !loading
  const confirmed = observationCurrent && !issue && !documentIssue && !(saved?.legacySoul && soulIssue) ? saved : null
  const choices = confirmed ? MOTE_BEHAVIOR_AXES.map(axis => ({ axis, choice: axis.choices.find(choice => choice.value === confirmed.preferences[axis.id]) })) : []
  const selected = choices.flatMap(({ axis, choice }) => choice ? [{ axis, choice }] : [])
  const hasPreferences = selected.length > 0 || !!confirmed?.preferences.custom
  const sourceIssue = observationCurrent ? issue ?? (documentIssue || saved?.legacySoul && soulIssue ? 'Saved behavior is unconfirmed.' : null) : null
  return <section className="mote-behavior-summary" aria-labelledby={heading}>
    <div className="mote-behavior-summary__heading">
      <h3 id={heading}>How we work together</h3>
      <button type="button" className="mote-behavior-summary__edit" aria-label="Edit behavior settings" aria-haspopup="dialog"
        onClick={event => onEdit(event.currentTarget)}>Edit behavior</button>
    </div>
    {confirmed ? <div className="mote-behavior-summary__saved">
      {confirmed.code ? <span className="mote-behavior-summary__tag"><small>MBTI style · </small>{confirmed.code}</span> : null}
      {selected.length ? <dl className="mote-behavior-summary__choices">{selected.map(({ axis, choice }) => <div key={axis.id} data-behavior-axis={axis.id}>
        <dt>{axis.label}</dt><dd><strong>{choice.title}</strong></dd>
      </div>)}</dl> : null}
      {!hasPreferences ? <p className="mote-behavior-summary__empty">No preferences set yet.</p> : null}
      <details className="mote-behavior-summary__details">
        <summary>Behavior details<ThemeNavigationDownIcon size={12} aria-hidden /></summary>
        <dl>{choices.map(({ axis, choice }) => <div key={axis.id} data-behavior-rule={axis.id}>
          <dt>{axis.label}</dt><dd>{choice?.rule ?? 'No preference set'}</dd>
        </div>)}</dl>
        {confirmed.preferences.custom ? <div className="mote-behavior-summary__custom"><strong>Custom preferences</strong><p>{confirmed.preferences.custom}</p></div> : null}
      </details>
    </div> : null}
    {!confirmed && !sourceIssue ? <p role="status" className="mote-details__hint">Reading saved behavior…</p> : null}
    {sourceIssue ? <Notice tone="unknown" density="compact" messageRole="status"
      actions={<Button type="button" onClick={() => setAttempt(value => value + 1)}>Retry settings</Button>}>{sourceIssue}</Notice> : null}
    <details className="mote-details__soul" onToggle={event => setSoulOpen(event.currentTarget.open)}><summary><ThemeFileTextIcon size={12} aria-hidden />Original files<ThemeNavigationDownIcon size={12} aria-hidden /></summary>
      <dl className="mote-details__file-workspace"><dt>Workspace</dt><dd>{scope.workspace.name}</dd></dl>
      {soulOpen && confirmed?.legacySoul && hasPreferences ? <p className="mote-details__hint">Saved in your original SOUL. Save preferences once to move them into BEHAVIOR.md.</p> : null}
      {soulOpen ? <div className="mote-details__original-context">
        <span className="mote-details__hint">topic.md · {scope.topic.summary ? 'saved context' : 'profile'}</span>
        {scope.topic.summary ? <p>{scope.topic.summary}</p> : null}
        <Button type="button" onClick={() => void onOpenPath(scope.rootPath + '/topic.md')}>Open original context</Button>
      </div> : null}
      {soulOpen ? <p className="mote-details__hint">SOUL.md · self instructions</p> : null}
      {active && soulOpen && (soul !== null || scope.topic.soul) ? <AgentMarkdown content={soul ?? scope.topic.soul!.content} className="mote-details__prose" sourcePath={scope.rootPath + '/' + MOTE_SOUL_PATH}
        workspaceRoot={scope.workspace.path} openWorkspaceFile={path => { void onOpenPath(path) }} /> : soulOpen && soul === null && !scope.topic.soul ? <p className="mote-details__hint">Open the original file to inspect it.</p> : null}
      {soulReadIssue ? <p role="status" className="mote-details__issue">{soulReadIssue}</p> : null}
      <p className="mote-details__hint">Saved changes apply to new Sessions. Current discussions keep their context; your current directions take priority.</p>
      <div className="mote-details__original-actions">
        <Button type="button" onClick={() => void onOpenPath(scope.rootPath + '/' + MOTE_SOUL_PATH)}>Open original SOUL</Button>
        {confirmed?.document ? <Button type="button" onClick={() => void onOpenPath(scope.rootPath + '/' + MOTE_BEHAVIOR_PATH)}>Open original behavior file</Button> : null}
      </div>
    </details>
  </section>
}

/** Pause only automatic observation; the last displayed original revision remains honest. */
function useMoteFileRevision(workspaceId: string, active: boolean): number {
  const observed = useAppStore(state => active ? state.workspaceFileRevisions[workspaceId] ?? 0 : null)
  const held = useRef(observed ?? useAppStore.getState().workspaceFileRevisions[workspaceId] ?? 0)
  if (observed !== null) held.current = observed
  return held.current
}
