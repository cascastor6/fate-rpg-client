import { useState } from 'react'
import { Link } from 'react-router-dom'
import { friendlyError } from '../lib/errors.ts'
import { supabase } from '../lib/supabase.ts'
import { NpcRoster } from '../npcs/NpcRoster.tsx'
import { useSession } from '../session/SessionProvider.tsx'
import { buildCampaign } from '../sheet/templates.ts'
import type { BlockRow, CharacterRow } from '../sheet/types.ts'
import { useSheet } from '../sheet/useSheet.ts'
import { Button, Card, Notice } from '../ui/primitives.tsx'
import { CardSkeleton } from '../ui/Skeleton.tsx'
import { SessionHeader } from './SessionHeader.tsx'
import { SheetPage } from './SheetPage.tsx'

/**
 * Campaign tab (SPEC §8.4): a GM-edited page every member can read (campaign aspects,
 * setting, notes, anything) plus "People": NPCs that aren't tied to a scene.
 * Players reach it at /s/:id/campaign; the GM inside the GM screen.
 */
export default function CampaignPage({ embedded = false }: { embedded?: boolean }) {
  const { characters, isGm } = useSession()
  const campaign = characters.find((c) => c.kind === 'campaign')
  const people = isGm ? <NpcRoster boardScene={null} mode="campaign" /> : <People />

  if (!campaign) {
    return (
      <>
        {!embedded && <SessionHeader tabs />}
        <main id="main" tabIndex={-1} className="mx-auto flex max-w-screen-sm flex-col gap-4 px-3 pt-4 pb-28">
          {isGm ? <SetUp /> : (
            <p className="rounded-2xl border border-dashed border-[color:var(--border)] p-8 text-center text-[color:var(--muted)]">
              The GM hasn’t set up the campaign page yet.
            </p>
          )}
          {people}
        </main>
      </>
    )
  }
  return (
    <SheetPage
      key={campaign.id}
      characterId={campaign.id}
      embedded={embedded}
      extra={<section className="mt-4 flex flex-col gap-3 border-t border-[color:var(--border)] pt-4">{people}</section>}
    />
  )
}

function SetUp() {
  const { session, refresh } = useSession()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const create = async () => {
    setBusy(true)
    const { error: err } = await supabase.rpc('create_character', { p_session_id: session.id, p_sheet: buildCampaign() })
    if (err) {
      setError(friendlyError(err))
      setBusy(false)
      return
    }
    await refresh()
  }
  return (
    <Card>
      <h1 className="text-xl font-bold">Campaign page</h1>
      <p className="mt-1 text-[color:var(--muted)]">
        A page every player can read: campaign aspects (current and impending issues), setting aspects, notes, and the NPCs who
        matter across scenes. You can add any blocks and sections, just like a character sheet.
      </p>
      {error && <div className="mt-3"><Notice tone="error">{error}</Notice></div>}
      <Button className="mt-4" busy={busy} onClick={() => void create()}>Set up the campaign page</Button>
    </Card>
  )
}

/** Players: read-only cards for the NPCs the GM has shown. */
function People() {
  const { characters } = useSession()
  const npcs = characters.filter((c) => c.kind === 'npc' && c.visible_to_players)
  return (
    <section aria-label="People" className="flex flex-col gap-3">
      <h2 className="px-1 text-sm font-semibold uppercase tracking-wide text-[color:var(--muted)]">People ({npcs.length})</h2>
      {npcs.length === 0
        ? <p className="rounded-xl border border-dashed border-[color:var(--border)] p-4 text-center text-sm text-[color:var(--muted)]">No one here yet.</p>
        : npcs.map((c) => <Person key={c.id} npc={c} />)}
    </section>
  )
}

function Person({ npc }: { npc: CharacterRow }) {
  const { session } = useSession()
  const { snapshot } = useSheet(npc.id)
  if (snapshot.status === 'loading') return <CardSkeleton />
  const aspects = snapshot.status === 'ready'
    ? snapshot.data.blocks.filter((b: BlockRow) => b.type === 'aspect' && typeof b.value === 'string' && b.value.trim())
    : []
  return (
    <article aria-label={npc.name} className="rounded-2xl border border-[color:var(--border)] bg-[color:var(--card)] p-3 shadow-sm">
      <div className="flex items-center gap-2">
        <h3 className="flex-1 truncate text-lg font-bold">{npc.name}</h3>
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
    </article>
  )
}
