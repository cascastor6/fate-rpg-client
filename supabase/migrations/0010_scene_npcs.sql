-- Fate Table: NPCs belong to one scene, or to the campaign (SPEC §8.3.5, §8.4).
--
-- characters.scene_id: null = a campaign NPC (lives on the Campaign page);
-- set = that scene's NPC (listed only beside that scene; deleted with it).
-- Importing a campaign NPC into a scene makes a copy (client side: create_character,
-- then set scene_id), so each scene's NPC keeps its own stress and notes.

alter table public.characters
  add column scene_id uuid references public.scenes(id) on delete cascade,
  add constraint characters_scene_only_npcs check (scene_id is null or kind = 'npc');

create index characters_scene_idx on public.characters (scene_id) where scene_id is not null;

-- The GM sets it with a plain update (RLS already limits NPC updates to the GM).
grant update (scene_id) on public.characters to authenticated;

-- characters_guard: as in 0008, plus scene_id must point at a scene in the same session,
-- and only the GM may change it.
create or replace function private.characters_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.session_id <> old.session_id or new.kind <> old.kind then
    perform private.fail('invalid_input');
  end if;
  if new.owner_id is distinct from old.owner_id and not private.is_session_gm(old.session_id) then
    perform private.fail('not_gm');
  end if;
  if new.scene_id is distinct from old.scene_id then
    if not private.is_session_gm(old.session_id) then perform private.fail('not_gm'); end if;
    if new.scene_id is not null and not exists (
      select 1 from public.scenes s where s.id = new.scene_id and s.session_id = new.session_id) then
      perform private.fail('invalid_input');
    end if;
  end if;
  if new.kind = 'pc' and new.visible_to_players then
    new.visible_to_players := false;  -- PCs are always visible; the flag only means something for NPCs
  end if;
  if new.kind = 'campaign' then
    new.visible_to_players := true;   -- the campaign page is always readable by members
  end if;
  return new;
end $$;
