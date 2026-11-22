import { MobileHeaderMenu } from '../navigation/MobileHeaderMenu'
import { MobileAvatarNoticeOutlet, MobileNotice, MobileNoticeScope } from '../notices/MobileNotice'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { SearchInput } from '@agentmux/client-ui/input'
import type { KnowledgeTopic, TopicCategory, TopicKnowledgeSource } from '@agentmux/core/control'
import type { OpenHttpLink } from '@agentmux/client-ui/components/AgentMarkdown'
import { MobileTopicKnowledge } from './MobileTopicKnowledge'
import type { TopicsRpc } from './topics-source'
import { MobileTopicOrganization, type TopicOrganizationSource } from './MobileTopicOrganization'
import { knowledgePosition, type TopicsNavigationController } from './topics-navigation'
import { MobileWorkfaceFrame, MobileWorkfacePane } from '../layout/MobileWorkfaceFrame'
import { workfacePanes } from '../layout/workface-presentation'
import './topics.css'

const ThemeNavigationSubmenuIcon = semanticIconComponent('navigation.submenu')
const ThemeObjectTopicIcon = semanticIconComponent('object.topic')

type DirectoryCategory = TopicCategory & { retainedTitle?: true }
type TopicCopy = Pick<KnowledgeTopic, 'title' | 'summary'>
type DirectorySearchRead = { rpc: TopicsRpc; topics: KnowledgeTopic[]; issue: string; loading: boolean }

function retainCategoryTitle(observed: TopicCategory, previous?: DirectoryCategory): DirectoryCategory {
  if (observed.readError === undefined || !previous || previous.hostId !== observed.hostId
      || previous.readError !== undefined && !previous.retainedTitle) return observed
  return { ...observed, title: previous.title, retainedTitle: true }
}

function mergeTopicScope(previous: KnowledgeTopic[], observed: KnowledgeTopic[], incomplete: boolean): KnowledgeTopic[] {
  if (!incomplete) return observed
  const known = new Map(previous.map(value => [value.topicId, value]))
  for (const value of observed) known.set(value.topicId, value)
  return [...known.values()]
}

function topicOriginKey(value: Pick<KnowledgeTopic, 'hostId' | 'zoneId' | 'topicId'>): string {
  return JSON.stringify([value.hostId, value.zoneId, value.topicId])
}

function sameTopicOrigin(left: KnowledgeTopic, right: KnowledgeTopic): boolean {
  return left.topicId === right.topicId && left.hostId === right.hostId && left.zoneId === right.zoneId
}

function categorySourceLabel(category: TopicCategory, peers: TopicCategory[]): string {
  const parts = (value: TopicCategory) => value.directoryPath.split(/[\\/]+/).filter(Boolean)
  const path = parts(category), alternatives = peers.map(parts)
  for (let depth = 1; depth <= path.length; depth++) {
    const suffix = path.slice(-depth).join('/')
    if (alternatives.every(other => other.slice(-depth).join('/') !== suffix)) return suffix
  }
  return `${category.hostId} · ${category.directoryPath}`
}

export type MobileTopicsSurfaceProps = { rpc: TopicsRpc; navigation: TopicsNavigationController; visible?: boolean;
  wide?: boolean; client?: AgentMuxHostedClient | null; connected?: boolean;
  renderWorkface(topic: KnowledgeTopic, visible: boolean): ReactNode; openSource(source: TopicKnowledgeSource): void | Promise<void>;
  openHttpLink?: OpenHttpLink; onBackChange?(back: (() => void) | null): void }
/** Content facts stay local; all navigation positions come from the original controller. */
export function MobileTopicsSurface({ rpc, navigation, client, connected, renderWorkface, openSource, openHttpLink, onBackChange, visible = true, wide = false }: MobileTopicsSurfaceProps) {
  const { state, send } = navigation
  const { categoryId, topicId: selectedTopicId } = state.context
  const topicId = selectedTopicId, mode = state.context.mode === 'knowledge' ? 'knowledge' : 'topics'
  const query = state.directoryQuery
  const source = state.sources.at(-1)?.value.source
  const sourceActive = Boolean(source && source.kind !== 'topic')
  const topicBackLabel = source?.kind === 'topic' ? '返回知识' : undefined
  const [categoryDirectory, setCategories] = useState<{ rpc: TopicsRpc; categories: DirectoryCategory[] } | null>(null)
  const categories = categoryDirectory?.rpc === rpc ? categoryDirectory.categories : []
  const category = categories.find(value => value.categoryId === categoryId) ?? null
  const [branchReads, setTopicDirectories] = useState<{ rpc: TopicsRpc; topics: Record<string, KnowledgeTopic[]> } | null>(null)
  const topicDirectories = branchReads?.rpc === rpc ? branchReads.topics : {}
  const [topicFacts, setTopicFacts] = useState<TopicOrganizationSource[]>([])
  const [topicCopies, setTopicCopies] = useState<{ rpc: TopicsRpc; confirmed: ReadonlyMap<string, TopicCopy> } | null>(null)
  const confirmedCopies = topicCopies?.rpc === rpc ? topicCopies.confirmed : undefined
  const readableCopy = (value: KnowledgeTopic): TopicCopy => confirmedCopies?.get(topicOriginKey(value)) ?? value
  const presentTopic = (value: KnowledgeTopic): KnowledgeTopic => {
    const { title, summary } = readableCopy(value)
    return value.title === title && value.summary === summary ? value : { ...value, title, summary }
  }
  const inTopic = selectedTopicId !== null
  const workfaceTopics = topicFacts.map(fact => fact.rpc === rpc ? presentTopic(fact.topic) : fact.topic)
  const selectedFact = topicFacts.find(fact => fact.topic.topicId === selectedTopicId)
  const currentTopic = workfaceTopics.find(value => value.topicId === selectedTopicId) ?? null
  const contextRef = useRef(state.context); contextRef.current = state.context
  const [topicIssues, setTopicIssues] = useState<Record<string, string>>({}), [topicLoading, setTopicLoading] = useState<string | null>(null)
  const [categoryIssue, setCategoryIssue] = useState(''), [loading, setLoading] = useState(true), [refresh, setRefresh] = useState(0)
  const [categoryRetry, setCategoryRetry] = useState(0)
  const [searchRead, setSearchRead] = useState<DirectorySearchRead | null>(null)
  const [searchRetry, setSearchRetry] = useState(0)
  const searchInput = useRef<HTMLInputElement>(null)
  const [organizationBack, setOrganizationBack] = useState<(() => void) | null>(null)
  const panes = workfacePanes({ active: visible && !organizationBack, split: wide && !sourceActive && mode === 'topics', hasSelection: !sourceActive && inTopic || mode === 'knowledge' })
  const directoryVisible = panes.navigation.observed
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const searching = normalizedQuery !== ''
  const metadataVisible = visible && (wide || !sourceActive)
  const readSearch = metadataVisible && searching
  const topicObserved = metadataVisible && !organizationBack && inTopic
  const reportOrganizationBack = useCallback((back: (() => void) | null) => setOrganizationBack(() => back), [])
  const backToDiscussion = useCallback(() => send({ type: 'mode', scope: selectedTopicId, mode: 'discussion' }), [send, selectedTopicId])
  const backToCategory = useCallback(() => send({ type: 'topic-back' }), [send])
  const backToAllCategories = useCallback(() => send({ type: 'category', categoryId: null }), [send])
  const position = knowledgePosition(state, selectedTopicId)
  const backInKnowledge = useCallback(() => send({ type: 'knowledge-back', scope: selectedTopicId, to: position.view === 'edit' ? 'read' : 'list' }), [send, selectedTopicId, position.view])
  const activeBack = organizationBack ?? (mode === 'knowledge' ? position.view !== 'list' ? backInKnowledge : backToDiscussion
    : inTopic ? backToCategory : categoryId ? backToAllCategories : null)
  useLayoutEffect(() => {
    if (!visible || sourceActive || !onBackChange) return
    onBackChange(activeBack)
    return () => onBackChange(null)
  }, [visible, sourceActive, onBackChange, activeBack])
  const [deepLinkIssue, setDeepLinkIssue] = useState(''), [deepLinkRetry, setDeepLinkRetry] = useState(0)
  // Only live, successful reads publish copy. Scope membership and errors stay with each receipt.
  const rememberTopicCopies = useCallback((observed: KnowledgeTopic[]) => {
    setTopicCopies(previous => {
      const known = previous?.rpc === rpc ? previous.confirmed : undefined
      let updated: Map<string, TopicCopy> | undefined
      for (const value of observed) {
        if (value.readError !== undefined) continue
        const key = topicOriginKey(value), copy = (updated ?? known)?.get(key)
        if (copy?.title === value.title && copy.summary === value.summary) continue
        updated ??= new Map(known)
        updated.set(key, { title: value.title, summary: value.summary })
      }
      return updated ? { rpc, confirmed: updated } : previous
    })
  }, [rpc])
  const observeListedTopics = useCallback((observed: KnowledgeTopic[]) => {
    rememberTopicCopies(observed)
    setTopicFacts(previous => {
      if (!observed.length || !previous.length) return previous
      const byId = new Map(observed.map(value => [value.topicId, value]))
      let changed = false
      const updated = previous.map(fact => {
        if (fact.rpc !== rpc) return fact
        const value = fact.topic, incoming = byId.get(value.topicId)
        if (!incoming || !sameTopicOrigin(incoming, value)) return fact
        const { title, summary } = incoming.readError === undefined ? incoming : value
        if (title === value.title && summary === value.summary && incoming.readError === value.readError) return fact
        changed = true
        const { readError, ...original } = value
        return { rpc, topic: { ...original, title, summary,
          ...(incoming.readError === undefined ? {} : { readError: incoming.readError }) } }
      })
      return changed ? updated : previous
    })
  }, [rememberTopicCopies, rpc])
  useEffect(() => {
    if (!topicObserved || !selectedTopicId || currentTopic && deepLinkRetry === 0) return
    let live = true
    const target = selectedTopicId, sourceRpc = selectedFact?.rpc ?? rpc
    void sourceRpc('topic.inspect', { topicId: target }).then(result => {
      if (!live || contextRef.current.topicId !== target) return
      if (!result.topic || result.topic.topicId !== target || selectedFact && !sameTopicOrigin(result.topic, selectedFact.topic)) {
        setDeepLinkIssue('还没确认这个 Topic，可以重试。'); return
      }
      const value = result.topic
      if (sourceRpc === rpc) rememberTopicCopies([value])
      setTopicFacts(values => {
        const existing = values.find(item => item.topic.topicId === target)
        if (existing && existing.rpc !== sourceRpc) return values
        const topic = existing && value.readError !== undefined && sameTopicOrigin(value, existing.topic)
          ? { ...value, title: existing.topic.title, summary: existing.topic.summary } : value
        const fact = { rpc: sourceRpc, topic }
        return existing ? values.map(item => item === existing ? fact : item) : [...values, fact]
      })
      setDeepLinkIssue('')
      setDeepLinkIssue(result.unavailable.map(item => `${item.message} ${item.recovery}`).join('\n'))
    }).catch(error => { if (live && contextRef.current.topicId === target) setDeepLinkIssue(`Topic 读取失败：${error instanceof Error ? error.message : String(error)}。可以重试。`) })
    return () => { live = false }
  }, [rpc, selectedTopicId, selectedFact?.rpc, selectedFact?.topic.zoneId, topicObserved, deepLinkRetry, rememberTopicCopies])
  useEffect(() => {
    if (!metadataVisible) return
    let live = true; setLoading(true)
    void rpc('topic.category.ls', {}).then(result => {
      if (live) {
        setCategories(previous => {
          const known = new Map((previous?.rpc === rpc ? previous.categories : []).map(value => [value.categoryId, value]))
          const observed = result.unavailable.length ? known : new Map<string, DirectoryCategory>()
          for (const value of result.categories) observed.set(value.categoryId, retainCategoryTitle(value, known.get(value.categoryId)))
          return { rpc, categories: [...observed.values()] }
        })
        setCategoryIssue(result.unavailable.map(value => `${value.message} ${value.recovery}`).join('\n'))
      }
    }).catch(error => { if (live) setCategoryIssue(`分类读取失败：${error instanceof Error ? error.message : String(error)}。可以重试。`) })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [rpc, refresh, categoryRetry, metadataVisible])
  useEffect(() => {
    if (!metadataVisible || !categoryId) return
    let live = true
    const requestedCategoryId = categoryId
    setTopicLoading(requestedCategoryId)
    void rpc('topic.ls', { categoryId: requestedCategoryId }).then(result => {
      if (live) {
        setTopicDirectories(previous => {
          const topics = previous?.rpc === rpc ? previous.topics : {}
          const observed = mergeTopicScope(topics[requestedCategoryId] ?? [], result.topics, result.unavailable.length > 0)
          return { rpc, topics: { ...topics, [requestedCategoryId]: observed } }
        })
        observeListedTopics(result.topics)
        setTopicIssues(previous => ({ ...previous, [requestedCategoryId]: result.unavailable.map(value => `${value.message} ${value.recovery}`).join('\n') }))
      }
    }).catch(error => { if (live) setTopicIssues(previous => ({ ...previous, [requestedCategoryId]: `Topic 读取失败：${error instanceof Error ? error.message : String(error)}。可以重试。` })) })
      .finally(() => { if (live) setTopicLoading(null) })
    return () => { live = false }
  }, [rpc, categoryId, refresh, metadataVisible, observeListedTopics])
  useEffect(() => {
    if (!readSearch) return
    let live = true
    setSearchRead(previous => ({ rpc, topics: previous?.rpc === rpc ? previous.topics : [], issue: '', loading: true }))
    void rpc('topic.ls', {}).then(result => {
      if (!live) return
      const issue = result.unavailable.map(value => `${value.message} ${value.recovery}`).join('\n')
      setSearchRead(previous => {
        const topics = mergeTopicScope(previous?.rpc === rpc ? previous.topics : [], result.topics, result.unavailable.length > 0)
        return { rpc, topics, issue, loading: false }
      })
      observeListedTopics(result.topics)
    }).catch(error => {
      if (live) setSearchRead(previous => ({ rpc, topics: previous?.rpc === rpc ? previous.topics : [],
        issue: (error instanceof Error ? error.message : String(error)) || '原 Topics 目录读取失败。', loading: false }))
    })
    return () => { live = false }
  }, [rpc, readSearch, refresh, searchRetry, observeListedTopics])
  function open(value: KnowledgeTopic, originalCategoryId?: string | null) {
    if (value.topicId !== selectedTopicId || selectedFact?.rpc !== rpc) setDeepLinkIssue('')
    const presented = presentTopic(value)
    setTopicFacts(values => {
      const existing = values.find(item => item.topic.topicId === value.topicId)
      const fact = { rpc, topic: presented }
      if (!existing) return [...values, fact]
      // The active workface already receives its own authoritative read observations.
      if (existing.rpc === rpc && sameTopicOrigin(value, existing.topic) &&
          (existing.topic.readError === undefined || confirmedCopies?.has(topicOriginKey(existing.topic)))
          && (value.topicId === selectedTopicId || value.readError !== undefined)) return values
      return values.map(item => item === existing ? fact : item)
    })
    send({ type: 'topic', topicId: value.topicId, ...(originalCategoryId === undefined ? {} : { categoryId: originalCategoryId }) })
  }
  const matchesCategory = (value: TopicCategory) => value.title.toLocaleLowerCase().includes(normalizedQuery)
  const matchesTopic = (value: KnowledgeTopic) => {
    const { title, summary } = readableCopy(value)
    return `${title} ${summary}`.toLocaleLowerCase().includes(normalizedQuery)
  }
  const search = searchRead?.rpc === rpc ? searchRead : null
  const searchLoading = searching && (!search || search.loading || loading)
  const searchIssue = [search?.issue, categoryIssue].filter(Boolean).join('\n')
  const workfaceIssue = deepLinkIssue || currentTopic?.readError
  const topicsBySpace = new Map<string, KnowledgeTopic[]>()
  const ungrouped: KnowledgeTopic[] = []
  if (searching) {
    // A partial observation cannot disprove a Topic already read from this owner.
    const indexed = new Map<string, KnowledgeTopic>()
    if (!search || search.loading || search.issue) {
      for (const branch of Object.values(topicDirectories)) for (const topic of branch) indexed.set(topic.topicId, topic)
    }
    for (const topic of search?.topics ?? []) indexed.set(topic.topicId, topic)
    const categorySpaces = new Set(categories.map(value => value.spaceId))
    for (const topic of indexed.values()) {
      let grouped = false
      for (const spaceId of topic.categorySpaceIds) {
        if (!categorySpaces.has(spaceId)) continue
        const topics = topicsBySpace.get(spaceId)
        if (topics) topics.push(topic)
        else topicsBySpace.set(spaceId, [topic])
        grouped = true
      }
      if (!grouped && matchesTopic(topic)) ungrouped.push(topic)
    }
  }
  const matchingCategories = categories.filter(value => matchesCategory(value) || topicsBySpace.get(value.spaceId)?.some(matchesTopic))
  const hasResults = matchingCategories.length > 0 || ungrouped.length > 0
  const matchingSources = new Map<string, Set<TopicCategory>>()
  if (searching) {
    for (const value of matchingCategories) for (const topic of topicsBySpace.get(value.spaceId) ?? []) {
      if (!matchesTopic(topic) && !(categoryId === value.categoryId && matchesCategory(value))) continue
      const { title, summary } = readableCopy(topic)
      const label = JSON.stringify([value.title, title, summary, topic.readError])
      const sources = matchingSources.get(label) ?? new Set()
      sources.add(value)
      matchingSources.set(label, sources)
    }
  }
  const sourceLabels = new Map<string, string>()
  for (const sources of matchingSources.values()) if (sources.size > 1) {
    for (const value of sources) if (!sourceLabels.has(value.categoryId)) {
      sourceLabels.set(value.categoryId, categorySourceLabel(value, matchingCategories.filter(peer => peer !== value && peer.title === value.title)))
    }
  }
  function retryDirectory(searchOnly = false) {
    searchInput.current?.focus({ preventScroll: true })
    if (!searchOnly || categoryIssue) setCategoryRetry(value => value + 1)
    if (searchOnly) setSearchRetry(value => value + 1)
  }
  function topicRow(child: KnowledgeTopic, originalCategoryId?: string | null) {
    const { title, summary } = readableCopy(child)
    return <li key={child.topicId}><button className="mobile-topics-topic"
      aria-current={selectedTopicId === child.topicId ? 'page' : undefined} onClick={() => open(child, originalCategoryId)}>
      <ThemeObjectTopicIcon size={15} aria-hidden="true" /><span><strong>{title}</strong>
        {(!child.readError || summary) && <small>{summary}</small>}
        {child.readError && <small className="mobile-topics-issue">{child.readError}</small>}
      </span>
    </button></li>
  }
  return <MobileNoticeScope owner={client} identity={[categoryId,topicId]}><section className="mobile-topics mobile-topics-primary" aria-label="Topics">
    <header className="mobile-topics-actions mobile-page-header">
      <MobileHeaderMenu hidden={Boolean(inTopic || categoryId || sourceActive)} />
      {inTopic ? <button aria-label={topicBackLabel ?? '返回分类目录'} onClick={backToCategory}>{topicBackLabel ?? '返回'}</button>
        : categoryId && <button aria-label="返回所有分类" onClick={backToAllCategories}>返回</button>}
      <div className="mobile-topics-heading">{(inTopic || category) && <small>{category?.title ?? 'Topics'}</small>}<h1>{inTopic ? currentTopic?.title ?? 'Topic 未确认' : 'Topics'}</h1></div>
      {visible && <MobileAvatarNoticeOutlet header />}
    </header>
    <MobileTopicOrganization rpc={rpc} client={client ?? null} categories={categories} category={category} topic={selectedFact && currentTopic ? { rpc: selectedFact.rpc, topic: currentTopic } : null} visible={!sourceActive} onBackChange={reportOrganizationBack} onRefresh={() => setRefresh(value => value + 1)} onChanged={() => setRefresh(value => value + 1)} />
    {categoryIssue && !directoryVisible && <MobileNotice identity={[categoryId,topicId,categoryIssue]} className="mobile-topics-issue" role="status">{categoryIssue}</MobileNotice>}
    {workfaceIssue && <MobileNotice identity={[topicId,workfaceIssue]} className="mobile-topics-issue" role="status">{workfaceIssue}<button onClick={() => setDeepLinkRetry(value => value + 1)}>重试读取 Topic</button></MobileNotice>}
    <div className="mobile-topics-tabs" hidden={Boolean(organizationBack) || sourceActive && !wide} role="group" aria-label="Topic 内容"><button aria-pressed={mode === 'topics'} onClick={() => send({ type: 'mode', scope: selectedTopicId, mode: 'discussion' })}>{inTopic ? '讨论' : 'Topics'}</button><button aria-pressed={mode === 'knowledge'} onClick={() => send({ type: 'mode', scope: selectedTopicId, mode: 'knowledge' })}>知识</button></div>
    <MobileWorkfaceFrame className="mobile-topics-workspace" presentation={panes} data-knowledge={mode === 'knowledge' || undefined} data-source-active={sourceActive || undefined} hidden={Boolean(organizationBack)}>
    <MobileWorkfacePane className="mobile-topics-directory" pane="navigation" presentation={panes.navigation} aria-label="Topic 导航">
      <SearchInput ref={searchInput} className="mobile-topics-search" aria-label="查找 Topic 或分类" placeholder="查找 Topic 或分类"
        clearLabel="清除搜索" value={query} onValueChange={query => send({ type: 'directory-query', query })} />
      {!searching && loading && <p className="mobile-topics-empty" role="status">正在读取分类…</p>}
      {!searching && !loading && categoryIssue && <div className="mobile-topics-service mobile-topics-search-service">
        <p className="mobile-topics-issue" role="status">{categories.length ? '分类未读全，已读目录仍可使用。' : '分类目录暂时无法确认。'}</p>
        <button type="button" onClick={() => retryDirectory()}>重试读取分类</button>
        <details><summary>读取详情</summary><p className="mobile-topics-issue">{categoryIssue}</p></details>
      </div>}
      {searchLoading && <p className="mobile-topics-empty" role="status">正在查找 Topics…</p>}
      {searching && !searchLoading && searchIssue && <div className="mobile-topics-service mobile-topics-search-service">
        <p className="mobile-topics-issue" role="status">{hasResults ? '目录未查全，已查到的结果仍可打开。' : '目录未查全，暂时无法确认是否匹配。'}</p>
        <button type="button" onClick={() => retryDirectory(true)}>重新查找</button>
        <details><summary>读取详情</summary><p className="mobile-topics-issue">{searchIssue}</p></details>
      </div>}
      <ul className="mobile-topics-list mobile-topics-tree" aria-label="Topic 分类目录" hidden={!hasResults}>{matchingCategories.map(value => {
        const expanded = categoryId === value.categoryId
        const children = topicDirectories[value.categoryId] ?? []
        const issue = topicIssues[value.categoryId]
        const indexed = topicsBySpace.get(value.spaceId)
        const hits = indexed?.filter(matchesTopic) ?? []
        const matchingTopics = searching ? matchesCategory(value) ? indexed ?? [] : hits : children
        const origin = sourceLabels.get(value.categoryId)
        const directoryLabel = origin ? `${value.title} · ${origin}` : value.title
        return <li key={value.categoryId} data-topic-category={value.categoryId}>
          <button className="mobile-topics-category" aria-expanded={expanded} onClick={() => send({ type: 'category', categoryId: expanded ? null : value.categoryId })}>
            <ThemeNavigationSubmenuIcon size={14} aria-hidden="true" /><span><strong>{value.title}</strong>{origin && <small>{origin}</small>}{value.readError && <small>{value.readError}</small>}</span>
          </button>
          {expanded && <div className="mobile-topics-branch" data-topic-branch={value.categoryId}>
            {issue && <details className="mobile-topics-service"><summary>此分类更新未确认</summary><p className="mobile-topics-issue" role="status">{issue}</p><button type="button" onClick={() => setRefresh(current => current + 1)}>重试此分类</button></details>}
            <ul aria-label={`${directoryLabel}的 Topics`}>{matchingTopics.map(child => topicRow(child))}</ul>
            {topicLoading === value.categoryId && <p className="mobile-topics-empty" role="status">读取此分类的 Topics…</p>}
            {topicLoading !== value.categoryId && !matchingTopics.length && (!searching || !searchLoading && !searchIssue) && <p className="mobile-topics-empty">{issue ? '目录还没确认。' : children.length ? '没有匹配的 Topic。' : '此分类暂无已确认 Topic。'}</p>}
          </div>}
          {searching && !expanded && hits.length > 0 &&
            <ul className="mobile-topics-branch" aria-label={`${directoryLabel}中的查找结果`}>
              {hits.map(child => topicRow(child, value.categoryId))}
            </ul>}
        </li>
      })}
      {ungrouped.length > 0 && <li><p className="mobile-topics-empty">分类未确认的 Topics</p>
        <ul aria-label="分类未确认的 Topics">{ungrouped.map(child => topicRow(child, null))}</ul></li>}
      </ul>
      {searching && !searchLoading && !searchIssue && !hasResults && <p className="mobile-topics-empty" role="status">没有匹配的分类或 Topic。</p>}
      {!searching && !loading && !categoryIssue && !hasResults && <p className="mobile-topics-empty">暂无已确认分类。</p>}
      {categoryId && !category && !loading && <MobileNotice identity={[categoryId]} className="mobile-topics-issue" role="status">还没确认这个分类。可刷新目录或返回所有分类。</MobileNotice>}
    </MobileWorkfacePane>
    <div className="mobile-topics-knowledge-scope" hidden={mode !== 'knowledge' || inTopic || sourceActive && !wide}><MobileTopicKnowledge navigation={navigation} scopeTopicId={null} sourceTopicTitle={(hostId, zoneId, topicId) => confirmedCopies?.get(topicOriginKey({ hostId, zoneId, topicId }))?.title} wide={wide} client={client ?? null} {...(connected !== undefined ? { connected } : {})}
      visible={visible && !organizationBack && mode === 'knowledge' && !inTopic} rpc={rpc} title="All Topics" openSource={openSource} {...(openHttpLink ? { openHttpLink } : {})} /></div>
    {workfaceTopics.filter(value => state.positions.has(value.topicId)).map(value => <div key={value.topicId} className="mobile-topics-knowledge-scope" hidden={mode !== 'knowledge' || selectedTopicId !== value.topicId || sourceActive && !wide}><MobileTopicKnowledge navigation={navigation} scopeTopicId={value.topicId} wide={wide} client={client ?? null} {...(connected !== undefined ? { connected } : {})}
      visible={visible && !organizationBack && mode === 'knowledge' && selectedTopicId === value.topicId} rpc={rpc} title={value.title} openSource={openSource} {...(openHttpLink ? { openHttpLink } : {})} /></div>)}
    {workfaceTopics.filter(value => state.positions.has(value.topicId)).map(value => <MobileWorkfacePane key={value.topicId} className="mobile-topic-workface" pane="content" presentation={{ presented: panes.content.presented && selectedTopicId === value.topicId && mode === 'topics' && !sourceActive, observed: panes.content.observed && selectedTopicId === value.topicId && mode === 'topics' && !sourceActive }}>{renderWorkface(value, panes.content.observed && selectedTopicId === value.topicId && mode === 'topics' && !sourceActive)}</MobileWorkfacePane>)}
    </MobileWorkfaceFrame>
  </section></MobileNoticeScope>
}
