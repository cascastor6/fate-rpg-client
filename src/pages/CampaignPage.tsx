import { closestCenter, DndContext, KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { arrayMove, rectSortingStrategy, SortableContext, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { buildCampaign, cardRows, CARD_PRESETS, type CardPreset } from '../campaign/cards.ts'
import { canSpotlightBlock, useSpotlight } from '../gm/spotlight.ts'
import { friendlyError } from '../lib/errors.ts'
import { byPosition, positionBetween } from '../lib/positions.ts'
import { supabase } from '../lib/supabase.ts'
import { NpcCard } from '../npcs/NpcRoster.tsx'
import { useSession } from '../session/SessionProvider.tsx'
import { BlockEditor } from '../sheet/components/BlockEditor.tsx'
import { BlockView, type BlockActions } from '../sheet/components/Blocks.tsx'
import { AddBlockSheet } from '../sheet/components/EditSheets.tsx'
import { BLOCK_TYPE_INFO, defaultBlock } from '../sheet/defaults.ts'
import { newBlockId } from '../sheet/ids.ts'
import type { SheetData, SheetOpBody } from '../sheet/ops.ts'
import { buildTemplate } from '../sheet/templates.ts'
import type { BlockRow, BlockType, CharacterRow, SectionRow } from '../sheet/types.ts'
import { useSheet } from '../sheet/useSheet.ts'
import { BottomSheet } from '../ui/BottomSheet.tsx'
import { colorOf } from '../ui/colors.ts'
import { Button } from '../ui/primitives.tsx'
import { CardSkeleton } from '../ui/Skeleton.tsx'
import { toast } from '../ui/toast.tsx'
import { SessionHeader } from './SessionHeader.tsx'

/**
 * Campaign tab (SPEC §8.4): a blank board of cards every member can read. A card is either
 * a section of the session's campaign sheet (a title plus any blocks: campaign aspects,
 * places, factions, notes…) or a real NPC shown to players. The GM adds, edits and drags them.
 * Players reach it at /s/:id/campaign; the GM inside the GM screen.
 */
export default function CampaignPage({ embedded = false }: { embedded?: boolean }) {
  const { characters } = useSession()
  const campaign = characters.find((c) => c.kind === 'campaign')
  return (
    <>
      {!embedded && <SessionHeader tabs />}
      <main id="main" tabIndex={-1} className="mx-auto flex max-w-screen-lg flex-col gap-4 px-3 pt-4 pb-28">
        {campaign ? <WithSheet key={campaign.id} campaign={campaign} /> : <Board data={null} enqueue={null} />}
      </main>
    </>
  )
}

function WithSheet({ campaign }: { campaign: CharacterRow }) {
  const { snapshot, enqueue } = useSheet(campaign.id)
  if (snapshot.status === 'loading') return <div className="grid gap-3 md:grid-cols-2"><CardSkeleton /><CardSkeleton /></div>
  if (snapshot.status !== 'ready') return <Board data={null} enqueue={null} />
  return <Board data={snapshot.data} enqueue={enqueue} />
}

type Item =
  | { kind: 'card'; id: string; position: number; section: SectionRow }
  | { kind: 'npc'; id: string; position: number; npc: CharacterRow }

function Board({ data, enqueue }: { data: SheetData | null; enqueue: ((op: SheetOpBody) => void) | null }) {
  const { session, characters, isGm, refresh } = useSession()
  const [adding, setAdding] = useState(false)
  const npcs = characters.filter((c) => c.kind === 'npc' && !c.scene_id) // campaign NPCs; scene NPCs stay in their scene
  const items: Item[] = [
    ...(data?.sections ?? []).map((s): Item => ({ kind: 'card', id: s.id, position: s.position, section: s })),
    ...npcs.map((c): Item => ({ kind: 'npc', id: c.id, position: c.position, npc: c })),
  ].sort(byPosition)
  const endPosition = () => positionBetween(items.at(-1)?.position, null)
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  const addCard = async (p: CardPreset) => {
    setAdding(false)
    const position = endPosition()
    if (data && enqueue) {
      const { section, blocks } = cardRows(p, data.character.id, position)
      enqueue({ kind: 'insert_section', section })
      for (const b of blocks) enqueue({ kind: 'insert_block', block: b })
      return
    }
    // First card: create the campaign sheet with it, then move it after any NPCs already shown.
    const sheet = buildCampaign(p)
    const { data: id, error } = await supabase.rpc('create_character', { p_session_id: session.id, p_sheet: sheet })
    if (error) return toast(friendlyError(error), 'error')
    await supabase.from('sheet_sections').update({ position }).eq('character_id', id as string).eq('id', sheet.sections[0].id)
    await refresh()
  }
  const addNpc = async () => {
    setAdding(false)
    const sheet = { ...buildTemplate('npc', 'New NPC'), position: endPosition() }
    const { data: id, error } = await supabase.rpc('create_character', { p_session_id: session.id, p_sheet: sheet })
    if (error) return toast(friendlyError(error), 'error')
    const { error: e2 } = await supabase.from('characters').update({ visible_to_players: true }).eq('id', id as string)
    if (e2) toast(friendlyError(e2), 'error')
    await refresh()
  }
  const onDragEnd = async ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return
    const order = arrayMove(items, items.findIndex((x) => x.id === active.id), items.findIndex((x) => x.id === over.id))
    const i = order.findIndex((x) => x.id === active.id)
    const position = positionBetween(order[i - 1]?.position, order[i + 1]?.position)
    const moved = order[i]
    if (moved.kind === 'card') enqueue?.({ kind: 'patch_section', sectionId: moved.id, patch: { position } })
    else {
      const { error } = await supabase.from('characters').update({ position }).eq('id', moved.id)
      if (error) toast(friendlyError(error), 'error')
      await refresh()
    }
  }

  const grid = (
    <ul className="grid grid-cols-1 items-start gap-3 md:grid-cols-2">
      {items.map((x) =>
        x.kind === 'npc'
          ? (isGm ? <NpcCard key={x.id} npc={x.npc} boardScene={null} /> : <Person key={x.id} npc={x.npc} />)
          : <CampaignCard key={x.id} section={x.section} data={data!} enqueue={enqueue!} />,
      )}
    </ul>
  )

  return (
    <>
      <div className="flex items-center gap-2 px-1">
        <h1 className="flex-1 text-2xl font-bold">Campaign</h1>
        {isGm && <Button onClick={() => setAdding(true)}>+ Add card</Button>}
      </div>
      {isGm && <p className="px-1 text-sm text-[color:var(--muted)]">Everyone in the session can read this page (NPCs only when 👁 Shown). Drag cards by ⠿ to arrange them. Copy an NPC into a scene from Scenes & NPCs → Import from campaign.</p>}
      {items.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-[color:var(--border)] p-8 text-center text-[color:var(--muted)]">
          {isGm ? 'A blank page. Add cards for campaign aspects, places, factions, NPCs, notes — anything.' : 'The GM hasn’t added anything here yet.'}
        </p>
      ) : isGm ? (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={(e) => void onDragEnd(e)}>
          <SortableContext items={items.map((x) => x.id)} strategy={rectSortingStrategy}>{grid}</SortableContext>
        </DndContext>
      ) : grid}

      {adding && (
        <BottomSheet open title="Add a card" onDismiss={() => setAdding(false)}>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {CARD_PRESETS.map((p) => (
              <Choice key={p.id} name={p.name} blurb={p.blurb} onClick={() => void addCard(p)} />
            ))}
            <Choice name="NPC" blurb="A real NPC: rollable skills, stress; import it into scenes" onClick={() => void addNpc()} />
          </div>
        </BottomSheet>
      )}
    </>
  )
}

function Choice({ name, blurb, onClick }: { name: string; blurb: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick}
      className="flex min-h-14 flex-col items-start justify-center rounded-xl border border-[color:var(--border)] px-4 py-2 text-left hover:border-amber-600">
      <span className="font-semibold">{name}</span>
      <span className="text-sm text-[color:var(--muted)]">{blurb}</span>
    </button>
  )
}

/** One campaign-sheet section as a card. The GM edits it in place; players read it. */
function CampaignCard({ section, data, enqueue }: { section: SectionRow; data: SheetData; enqueue: (op: SheetOpBody) => void }) {
  const { isGm, members } = useSession()
  const spotlight = useSpotlight()
  const sortable = useSortable({ id: section.id, disabled: !isGm })
  const [editing, setEditing] = useState<string | null>(null)
  const [menu, setMenu] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [addingBlock, setAddingBlock] = useState(false)
  const [removing, setRemoving] = useState(false)
  const cid = data.character.id
  const blocks = data.blocks.filter((b) => b.section_id === section.id).sort(byPosition)

  const addBlock = (type: BlockType) => {
    const id = newBlockId()
    const d = defaultBlock(type)
    const props = type === 'skill' ? { ...d.props, rollable: false } : d.props
    enqueue({ kind: 'insert_block', block: { character_id: cid, id, section_id: section.id, type, ...d, props, position: positionBetween(blocks.at(-1)?.position, null), version: 0 } })
    setEditing(id)
  }
  const removeCard = () => {
    setMenu(false)
    if (blocks.length && !window.confirm(`Delete the card “${section.title}” and everything on it?`)) return
    enqueue({ kind: 'delete_section', sectionId: section.id, withBlocks: true })
  }
  const actions: BlockActions = {
    canEdit: isGm,
    edit: (b) => setEditing(b.id),
    roll: () => {},
    send: enqueue,
    spot: {
      isLit: (b) => spotlight.isBlockLit(cid, b.id),
      toggle: (b) => void spotlight.toggleBlock(cid, b.id),
      canSpot: canSpotlightBlock,
      color: colorOf(members.find((m) => m.user_id === spotlight.current?.by)?.color).fill,
    },
  }
  const editingBlock = editing ? data.blocks.find((b) => b.id === editing) : undefined
  const visible = isGm ? blocks : blocks.filter(hasContent)

  return (
    <li ref={sortable.setNodeRef} style={{ transform: CSS.Translate.toString(sortable.transform), transition: sortable.transition }}
      aria-label={section.title}
      className={`rounded-2xl border border-[color:var(--border)] bg-[color:var(--card)] shadow-sm ${sortable.isDragging ? 'opacity-50' : ''}`}>
      <header className="flex items-center gap-1 border-b border-[color:var(--border)] px-1 py-1">
        {isGm && (
          <button type="button" {...sortable.attributes} {...sortable.listeners} aria-label={`Drag ${section.title}`}
            className="flex h-11 w-8 shrink-0 cursor-grab touch-none items-center justify-center text-[color:var(--muted)]">⠿</button>
        )}
        {isGm ? (
          <button type="button" onClick={() => setRenaming(true)} aria-label={`Rename ${section.title}`}
            className="min-h-11 min-w-0 flex-1 truncate text-left text-lg font-bold">{section.title}</button>
        ) : <h2 className="min-h-11 flex-1 truncate px-2 py-2 text-lg font-bold">{section.title}</h2>}
        {isGm && removing && <Button variant="ghost" className="text-sm" onClick={() => setRemoving(false)}>Done</Button>}
        {isGm && (
          <button type="button" onClick={() => setMenu(true)} aria-label={`${section.title} options`}
            className="flex size-11 items-center justify-center rounded-lg text-xl font-bold">⋯</button>
        )}
      </header>
      <div className="flex flex-col gap-1 p-2">
        {visible.length === 0 && <p className="px-2 py-1 text-sm italic text-[color:var(--muted)]">{isGm ? 'Empty card — add a block below.' : 'Nothing here yet.'}</p>}
        {visible.map((b) => (
          <Row key={b.id} remove={removing ? () => enqueue({ kind: 'delete_block', blockId: b.id }) : undefined} name={b.label || BLOCK_TYPE_INFO[b.type].name}>
            <BlockView block={b} a={actions} canRoll={false} />
          </Row>
        ))}
        {isGm && (
          <div className="flex flex-wrap gap-2 pt-1">
            <Button variant="ghost" className="border border-dashed border-[color:var(--border)] text-sm" onClick={() => addBlock('aspect')}>+ Aspect</Button>
            <Button variant="ghost" className="border border-dashed border-[color:var(--border)] text-sm" onClick={() => addBlock('skill')}>+ Skill</Button>
            <Button variant="ghost" className="border border-dashed border-[color:var(--border)] text-sm" onClick={() => addBlock('text')}>+ Text</Button>
            <Button variant="ghost" className="border border-dashed border-[color:var(--border)] text-sm" onClick={() => setAddingBlock(true)}>+ More…</Button>
          </div>
        )}
      </div>

      {editingBlock && <BlockEditor key={editingBlock.id} block={editingBlock} send={enqueue} onClose={() => setEditing(null)} />}
      {addingBlock && <AddBlockSheet data={data} sectionId={section.id} send={enqueue} onClose={() => setAddingBlock(false)} onAdded={(id) => { setAddingBlock(false); setEditing(id) }} />}
      {renaming && <RenameCard title={section.title} onSave={(title) => enqueue({ kind: 'patch_section', sectionId: section.id, patch: { title } })} onClose={() => setRenaming(false)} />}
      {menu && (
        <BottomSheet open title={section.title} onDismiss={() => setMenu(false)}>
          <div className="flex flex-col gap-2">
            <Button variant="secondary" onClick={() => { setMenu(false); setRenaming(true) }}>Rename card</Button>
            <Button variant="secondary" onClick={() => { setMenu(false); setAddingBlock(true) }}>Add a block…</Button>
            <Button variant="secondary" disabled={!blocks.length} onClick={() => { setMenu(false); setRemoving(true) }}>Remove blocks…</Button>
            <Link to={`/s/${data.character.session_id}/c/${cid}`}
              className="inline-flex min-h-11 items-center justify-center rounded-xl border border-[color:var(--border)] px-4 font-medium">
              Reorder blocks (full layout editor)
            </Link>
            <Button variant="ghost" className="text-red-700 dark:text-red-400" onClick={removeCard}>Delete card…</Button>
          </div>
        </BottomSheet>
      )}
    </li>
  )
}

function hasContent(b: BlockRow) {
  if (b.type === 'aspect' || b.type === 'consequence' || b.type === 'text' || b.type === 'image') return typeof b.value === 'string' && b.value.trim() !== ''
  return true
}

function Row({ children, remove, name }: { children: ReactNode; remove?: () => void; name: string }) {
  if (!remove) return <>{children}</>
  return (
    <div className="flex items-center gap-1">
      <div className="min-w-0 flex-1">{children}</div>
      <button type="button" onClick={remove} aria-label={`Remove ${name}`}
        className="flex size-11 shrink-0 items-center justify-center rounded-lg text-xl text-red-700 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950">×</button>
    </div>
  )
}

function RenameCard({ title, onSave, onClose }: { title: string; onSave: (t: string) => void; onClose: () => void }) {
  const [value, setValue] = useState(title)
  const save = () => {
    const t = value.trim().slice(0, 80)
    if (t && t !== title) onSave(t)
    onClose()
  }
  return (
    <BottomSheet open title="Card title" onDismiss={save}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); save() }}>
        <input value={value} onChange={(e) => setValue(e.target.value)} maxLength={80} aria-label="Card title" data-autofocus
          className="min-h-12 rounded-xl border border-[color:var(--border)] bg-[color:var(--bg)] px-3 text-lg" />
        <Button type="submit">Done</Button>
      </form>
    </BottomSheet>
  )
}

/** Players: a read-only card for an NPC the GM has shown. */
export function Person({ npc }: { npc: CharacterRow }) {
  const { session } = useSession()
  const { snapshot } = useSheet(npc.id)
  if (snapshot.status === 'loading') return <li><CardSkeleton /></li>
  const blocks = snapshot.status === 'ready' ? snapshot.data.blocks : []
  const aspects = blocks.filter((b: BlockRow) => b.type === 'aspect' && typeof b.value === 'string' && b.value.trim())
  const skills = blocks.filter((b: BlockRow) => b.type === 'skill' && b.label.trim())
  return (
    <li aria-label={npc.name} className="rounded-2xl border border-[color:var(--border)] bg-[color:var(--card)] p-3 shadow-sm">
      <div className="flex items-center gap-2">
        <h2 className="flex-1 truncate text-lg font-bold">{npc.name}</h2>
        <Link to={`/s/${session.id}/c/${npc.id}`} className="min-h-11 px-2 py-2.5 text-sm font-semibold text-amber-800 underline-offset-4 hover:underline dark:text-amber-400">
          Full sheet
        </Link>
      </div>
      {aspects.length > 0 ? (
        <ul className="mt-1 flex flex-col gap-1">
          {aspects.map((b) => (
            <li key={b.id}>
              <span className="block text-[11px] font-semibold uppercase tracking-wide text-[color:var(--muted)]">{b.label}</span>
              <span className="block font-semibold leading-snug">{b.value as string}</span>
            </li>
          ))}
        </ul>
      ) : <p className="text-sm italic text-[color:var(--muted)]">No aspects yet.</p>}
      {skills.length > 0 && (
        <p className="mt-2 text-sm text-[color:var(--muted)]">
          {skills.map((b) => `${b.label} ${Number(b.value) > 0 ? '+' : ''}${b.value}`).join(' · ')}
        </p>
      )}
    </li>
  )
}
