import type { GuideId } from './generated/agentmux-guides.js'

/** The compiler and the executable CLI use the same local read routes.
 * Keep this data independent of guide bodies and the running service. */
export const AGENTMUX_CLI_PLAYBOOKS = [
  { method: 'knowledge.playbook.site', guide: 'actions/knowledge-site', summary: 'Consult and maintain verified site notes for one hostname.' },
  { method: 'knowledge.playbook.consolidate', guide: 'actions/knowledge-consolidate', summary: 'Maintain original knowledge after a useful change or takeover.' },
  { method: 'knowledge.playbook.extract', guide: 'actions/knowledge-extract', summary: 'Prepare a read-only experience proposal.' },
  { method: 'knowledge.playbook.learn', guide: 'actions/knowledge-learn', summary: 'Apply only an approved candidate.' },
  { method: 'knowledge.playbook.dream', guide: 'actions/knowledge-dream', summary: 'Review episodes for a candidate without adopting it.' },
  { method: 'mote.playbook.group', guide: 'actions/mote-group', summary: 'Work with a built-in Group.' },
  { method: 'mote.playbook.direct', guide: 'actions/mote-direct', summary: 'Message another Mote privately.' },
  { method: 'mote.playbook.team', guide: 'actions/mote-team', summary: 'Assign, link and follow up on member work.' },
  { method: 'mote.playbook.main', guide: 'actions/mote-main', summary: 'Set up or recover Main and inspect original Threads.' },
  { method: 'mote.playbook.watch', guide: 'actions/mote-watch', summary: 'Set up, verify or stop a private watch on a subscribed conversation.' },
  { method: 'mote.playbook.matter', guide: 'actions/mote-matter', summary: 'Triage updates, keep a one-page matter note and follow up on commitments.' },
  { method: 'mote.playbook.presence', guide: 'actions/mote-presence', summary: 'Inspect preferences and heartbeat arrangements.' },
  { method: 'mote.playbook.pmo', guide: 'actions/mote-pmo', summary: 'Read the PMO work manual using the actual public commands.' },
] as const satisfies readonly {
  method: `${string}.playbook.${string}`
  guide: Extract<GuideId, `actions/${string}`>
  summary: string
}[]

export function moduleSkillCommand<Root extends string>(root: Root): `amux ${Root} --skill` {
  return `amux ${root} --skill`
}
