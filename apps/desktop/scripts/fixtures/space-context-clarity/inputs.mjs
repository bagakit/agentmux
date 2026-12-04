export const products = [
  'components/TopicKnowledgePanel.tsx', 'styles/topic-knowledge.css',
  'components/SurfaceToolDock.tsx', 'components/MoteFilesTool.tsx',
  'lib/surface-tool-dock.ts'
].map(file => 'apps/desktop/src/renderer/src/' + file)

export const fixtures = ['entry.tsx', 'host.css', 'index.html', 'main.cjs', 'knowledge-draft.cjs', 'inputs.mjs', 'mesh-space.ts', 'README.md']

export const meshSpaceProducts = ['store.ts', 'components/SourceAvailability.tsx', 'components/SourceLauncherRequest.tsx', 'hooks/useSourceLauncher.ts', 'lib/source-launcher-request.ts', 'lib/original-space-navigation.ts', 'components/LauncherAgentDevice.tsx', 'components/LauncherEnvironment.tsx', 'components/NewTabSurface.tsx', 'components/LauncherSecondarySurfaces.tsx', 'styles/launcher.css', 'lib/use-original-folder-labels.ts', 'lib/workbench-tab-presentation.ts', 'components/AgentSessionComposer.tsx', 'components/ordinary-space-member.css', 'components/ProjectFilesTool.tsx', 'components/WorkspaceFilesFrame.tsx', 'components/file-tree/useWorkspaceFileTree.ts', 'components/OrdinarySpaceMemberViewport.tsx', 'components/MountedSpaceAgent.tsx', 'components/MeshSpaceNavigation.tsx', 'components/mesh-space-directory.ts', 'components/space-device-directory.ts', 'components/settings/mesh-domain-observation.ts', 'components/settings/mesh-topology.ts', 'components/WorkspaceSidebar.tsx', 'components/SourceFolderNavigation.tsx', 'styles/space-tree.css'].map(file => 'apps/desktop/src/renderer/src/' + file)

export const draftProducts = [
  ...products.slice(0, 2),
  ...['TopicNavigationPanel', 'TopicKnowledgeDrafts', 'TopicKnowledgeEditor', 'ConfirmationDialog', 'WorkspaceFilesTool', 'TopicFilesTool'].map(name => 'apps/desktop/src/renderer/src/components/' + name + '.tsx'),
  'apps/desktop/src/renderer/src/styles/overlays.css',
]
