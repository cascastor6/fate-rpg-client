import { describe, expect, it } from 'vitest'
import type { Spotlight } from '../session/types.ts'
import { activeSpotlight, spotlightSubtitle } from './spotlight.ts'

const block = (o: Partial<Extract<Spotlight, { kind: 'block' }>>): Spotlight => ({
  kind: 'block', character_id: 'c', block_id: 'b', block_type: 'aspect', label: 'High Concept', text: 'Knight',
  character_kind: 'pc', owner_id: 'u1', character_name: 'Aldric', set_at: new Date().toISOString(), by: 'gm', ...o,
})

describe('spotlight', () => {
  it('describes whose item it is', () => {
    expect(spotlightSubtitle(block({}), 'u1')).toBe('Your high concept')
    expect(spotlightSubtitle(block({}), 'u2')).toBe('Aldric’s high concept')
    expect(spotlightSubtitle(block({ block_type: 'consequence', label: 'Mild' }), 'u2')).toBe('Aldric’s mild consequence')
    expect(spotlightSubtitle(block({ character_kind: 'npc', owner_id: undefined, character_name: undefined }), 'u2')).toBe('An NPC')
    expect(spotlightSubtitle({ kind: 'scene_aspect', scene_aspect_id: 'a', text: 'On Fire', zone_title: 'Warehouse', set_at: '', by: '' }, 'u')).toBe('Scene aspect · Warehouse')
  })
  it('ignores missing highlights and ones already there on load; live ones last 3 s', () => {
    expect(activeSpotlight(null, 's0')).toBeNull()
    const now = Date.parse('2026-11-25T12:00:00Z')
    expect(activeSpotlight(block({ set_at: '2026-11-25T11:59:59Z' }), 's1', now)).toBeNull() // on load
    const live = block({ set_at: '2026-11-25T12:00:05Z' })                                  // drifted clock
    expect(activeSpotlight(live, 's1', now)).not.toBeNull()
    expect(activeSpotlight(live, 's1', now + 2900)).not.toBeNull()
    expect(activeSpotlight(live, 's1', now + 3000)).toBeNull()
  })
})

describe('campaign spotlight', () => {
  it('says it is a campaign aspect', () => {
    const s = { kind: 'block', character_id: 'c', block_id: 'b', block_type: 'aspect', label: 'Current issue', text: 'The Order is Breaking',
      character_kind: 'campaign', character_name: 'Campaign', set_at: '', by: '' } as const
    expect(spotlightSubtitle(s, 'u')).toBe('Campaign · Current issue')
  })
})
