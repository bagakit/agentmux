import { presentKnowledgeSurface } from '../../../lib/knowledge-surface-navigation'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useAppStore } from '../../../store'
import { resolveNotesPreferences, type NotesPreferences } from '../../../../../shared/notes-preferences'
import { NotesSettingsPane, recallGuides } from '../NotesSettingsPane'
import type { SettingsModule } from '../settings-catalog'
import { saveConfigSlice } from '../save-config-slice'

const RecallIcon = semanticIconComponent('navigation.recall')


async function saveNotes(value: Required<NotesPreferences>, expected: Required<NotesPreferences>): Promise<void> {
  await saveConfigSlice((current, notes: Required<NotesPreferences>) => ({ ...current, notes: { ...current.notes, ...notes } }), value, expected)
}

export const notesSettingsModule = {
  id: 'notes', archetype: 'preference', group: 'know', title: 'Note', icon: RecallIcon,
  selectionAnimation: true,
  description: 'Read in Recall, find moved notes and manage notebook storage.',
  keywords: 'recall directory folder storage path work notes note notebook notebooks pages quick notes 随手记 笔记本 knowledge reading font size width wide',
  subpages: recallGuides.map(({ id, title }) => ({ field: id, title, description: 'Recall guide · Open Recall to work with your notes.', revealField: true as const })),
  searchTargets: [
    ...recallGuides.map(({ id, title, keywords }) => ({ id, title, keywords, kind: 'info' as const })),
    { id: 'notes-open', kind: 'action', title: 'Open Recall', keywords: '打开笔记 返回笔记 继续阅读' },
    { id: 'notes-font-size', title: 'Notes body text size', keywords: 'recall reading font size typography 笔记字号 字体 正文大小' },
    { id: 'notes-width', title: 'Reading width', keywords: 'recall notes wide standard 笔记阅读宽度 宽屏' },
    { id: 'notes-confirm-moves', title: 'Automatically confirm moved notes', keywords: 'recall auto confirm moves external file moves 自动确认 笔记移动 更新位置' },
    { id: 'notes-recovery-roots', title: 'Find moved notes in other folders', keywords: 'recall recovery roots additional directories search folders 找回笔记 查找目录 搜索范围' },
    { id: 'notes-storage', title: 'Notes directory', keywords: 'recall notebook storage folder path move notes 笔记目录 笔记库 搬迁 迁移 存储 路径' },
  ],
  savedSummary: config => { const saved = resolveNotesPreferences(config.notes); return `${saved.fontSize} px · ${saved.contentWidth === 'wide' ? 'Wide' : 'Standard'}` },
  Pane({ config, onClose }) {
    return <NotesSettingsPane preferences={config.notes} onSave={saveNotes} onOpenNotes={() => {
        onClose()
        void presentKnowledgeSurface('recall', useAppStore.getState().setMainSurface, { inputPolicy: 'target' })
      }} />
  }
} as const satisfies SettingsModule
