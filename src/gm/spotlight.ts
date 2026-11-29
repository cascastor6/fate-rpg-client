import { useCallback, useEffect, useState } from 'react'
import { friendlyError } from '../lib/errors.ts'
import { supabase } from '../lib/supabase.ts'
import { useSession } from '../session/SessionProvider.tsx'
import type { Spotlight } from '../session/types.ts'
import { toast } from '../ui/toast.tsx'

/** A highlight shows for this long on each device, timed from when that device got it (SPEC §8.2). */
export const SPOTLIGHT_SHOW_MS = 5000

/** set_at → when this device first saw it live (-Infinity: it was already there on load, so it's over). */
const firstSeen = new Map<string, number>()
/** Sessions whose initial spotlight value we've already looked at. */
const loaded = new Set<string>()

/**
 * The highlight if it's still showing on this device. The first value seen for a session (the row
 * as loaded) never shows: it was set before we arrived. Later ones show for 5 s from arrival, so
 * clock drift between devices doesn't matter.
 */
export function activeSpotlight(raw: unknown, sessionId: string, now = Date.now()): Spotlight | null {
  const initial = !loaded.has(sessionId)
  loaded.add(sessionId)
  if (!raw || typeof raw !== 'object') return null
  const s = raw as Spotlight
  if (!s.set_at) return null
  if (!firstSeen.has(s.set_at)) firstSeen.set(s.set_at, initial ? -Infinity : now)
  return now < spotlightEndsAt(s) ? s : null
}

/** When a highlight stops showing on this device. */
export function spotlightEndsAt(s: Spotlight): number {
  return (firstSeen.get(s.set_at) ?? -Infinity) + SPOTLIGHT_SHOW_MS
}

/** The live highlight, re-rendering when its 5 s are up. */
export function useActiveSpotlight(): Spotlight | null {
  const { session } = useSession()
  const [, tick] = useState(0)
  const s = activeSpotlight(session.spotlight, session.id)
  const setAt = s?.set_at
  useEffect(() => {
    if (!s) return
    const t = setTimeout(() => tick((n) => n + 1), Math.max(0, spotlightEndsAt(s) - Date.now()) + 20)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setAt])
  return s
}

/** "Bea's mild consequence", "Your high concept", "Aldric's sheet", "Scene aspect · Warehouse", "An NPC". */
export function spotlightSubtitle(s: Spotlight, uid: string): string {
  if (s.kind === 'scene_aspect') return s.zone_title ? `Scene aspect · ${s.zone_title}` : 'Scene aspect'
  if (s.character_kind === 'campaign') return `Campaign · ${s.label || 'campaign page'}`
  const isAspectLike = s.block_type === 'aspect' || s.block_type === 'consequence'
  const what = isAspectLike
    ? `${s.label ? s.label.toLowerCase() : s.block_type}${s.block_type === 'consequence' && !/consequence/i.test(s.label) ? ' consequence' : ''}`
    : 'sheet'
  if (s.character_kind === 'pc' && s.owner_id === uid) return `Your ${what}`
  if (!s.character_name) return 'An NPC'
  return `${s.character_name}’s ${what}`
}

/** "The GM highlights" / "Bea highlights". */
export function spotlightHeader(s: Spotlight): string {
  return !s.by_role || s.by_role === 'gm' ? 'The GM highlights' : `${s.by_name || 'A player'} highlights`
}

/** Can a sheet row be highlighted? (mirrors set_spotlight: no separators/images, needs something to show) */
export function canSpotlightBlock(b: { type: string; label: string; value: unknown }): boolean {
  if (b.type === 'separator' || b.type === 'image') return false
  const text = typeof b.value === 'string' ? b.value.trim() : ''
  if (b.type === 'aspect' || b.type === 'consequence' || b.type === 'text') return text !== ''
  return true
}

/**
 * Toggle the highlight on a block (anyone) or a scene aspect (GM), or clear it.
 * Pressing a row someone else lit re-highlights it as yours; players can only clear their own.
 */
export function useSpotlight() {
  const { session, isGm, uid } = useSession()
  const current = useActiveSpotlight()

  const call = useCallback(
    async (args: { p_character_id?: string; p_block_id?: string; p_scene_aspect_id?: string }) => {
      const { error } = await supabase.rpc('set_spotlight', { p_session_id: session.id, ...args })
      if (error) toast(friendlyError(error), 'error')
    },
    [session.id],
  )

  const isBlockLit = (characterId: string, blockId: string) =>
    current?.kind === 'block' && current.character_id === characterId && current.block_id === blockId
  const isSceneAspectLit = (id: string) => current?.kind === 'scene_aspect' && current.scene_aspect_id === id

  return {
    enabled: isGm,
    current,
    isBlockLit,
    isSceneAspectLit,
    toggleBlock: (characterId: string, blockId: string) =>
      isBlockLit(characterId, blockId) && (isGm || current?.by === uid)
        ? call({})
        : call({ p_character_id: characterId, p_block_id: blockId }),
    canClear: !!current && (isGm || current.by === uid),
    toggleSceneAspect: (id: string) => (isSceneAspectLit(id) ? call({}) : call({ p_scene_aspect_id: id })),
    clear: () => call({}),
  }
}
