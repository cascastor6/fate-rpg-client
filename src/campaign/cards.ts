// Campaign page cards (SPEC §8.4). A "card" is a section of the session's campaign sheet,
// holding any blocks; NPC cards are real NPC characters shown to players.

import { defaultBlock } from '../sheet/defaults.ts'
import { newBlockId, newSectionId } from '../sheet/ids.ts'
import type { BlockProps, BlockRow, BlockType, BlockValue, LogicalBlock, SectionRow, SheetJson } from '../sheet/types.ts'

type PresetBlock = { type: BlockType; label?: string; value?: BlockValue; props?: BlockProps }
export type CardPreset = { id: string; name: string; blurb: string; title: string; blocks: PresetBlock[] }

export const CARD_PRESETS: CardPreset[] = [
  { id: 'blank', name: 'Blank card', blurb: 'A title; add any blocks', title: 'New card', blocks: [] },
  {
    id: 'issues', name: 'Campaign aspects', blurb: 'Current and impending issues', title: 'Campaign aspects',
    blocks: [
      { type: 'aspect', label: 'Current issue', props: { role: 'other', hint: 'A problem the characters face now' } },
      { type: 'aspect', label: 'Impending issue', props: { role: 'other', hint: 'A threat on the horizon' } },
    ],
  },
  {
    id: 'place', name: 'Place or faction', blurb: 'Two aspects and notes', title: 'New place',
    blocks: [
      { type: 'aspect', label: 'Aspect' },
      { type: 'aspect', label: 'Aspect' },
      { type: 'text', label: 'Notes' },
    ],
  },
  {
    id: 'npc_card', name: 'Character card', blurb: 'Aspects and skills, no dice (for flavour)', title: 'New character',
    blocks: [
      { type: 'aspect', label: 'High Concept', props: { role: 'high_concept' } },
      { type: 'aspect', label: 'Aspect' },
      { type: 'skill', label: 'Good at', value: 2, props: { rollable: false } },
    ],
  },
  { id: 'notes', name: 'Notes', blurb: 'Free text', title: 'Notes', blocks: [{ type: 'text', label: 'Notes' }] },
]

function presetBlocks(p: CardPreset) {
  return p.blocks.map((b) => {
    const d = defaultBlock(b.type)
    return { id: newBlockId(), type: b.type, label: b.label ?? d.label, value: b.value ?? d.value, props: { ...d.props, ...b.props } }
  })
}

/** Rows (section + blocks) for a new card on an existing campaign sheet. */
export function cardRows(p: CardPreset, characterId: string, position: number): { section: SectionRow; blocks: BlockRow[] } {
  const section: SectionRow = { character_id: characterId, id: newSectionId(), title: p.title, position, version: 0 }
  const blocks = presetBlocks(p).map((b, i): BlockRow => ({
    character_id: characterId, id: b.id, section_id: section.id, type: b.type, label: b.label, value: b.value, props: b.props,
    position: (i + 1) * 1024, version: 0,
  }))
  return { section, blocks }
}

/** The campaign sheet, created with its first card (the page starts blank). */
export function buildCampaign(first?: CardPreset): SheetJson {
  const sections = first ? [{ id: newSectionId(), title: first.title }] : []
  const blocks: LogicalBlock[] = first
    ? presetBlocks(first).map((b) => ({ id: b.id, type: b.type, label: b.label, value: b.value, section: sections[0].id, ...b.props }))
    : []
  return { format: 'fate-table-sheet', version: 1, kind: 'campaign', name: 'Campaign', template: 'blank', fate_points: 0, refresh: 0, sections, blocks }
}
