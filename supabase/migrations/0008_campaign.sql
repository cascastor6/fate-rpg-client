-- Fate Table: the campaign page (SPEC §8.4).
-- One sheet per session with kind = 'campaign': campaign aspects, setting, notes, any
-- blocks the GM likes. It reuses the sheet tables and RLS: only the GM can create or edit
-- it, every member can read it (visible_to_players is always true for it).

alter table public.characters drop constraint characters_kind_check;
alter table public.characters add constraint characters_kind_check check (kind in ('pc','npc','template','campaign'));
create unique index characters_one_campaign on public.characters (session_id) where kind = 'campaign';

-- characters_guard: the campaign page can't be hidden.
create or replace function private.characters_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.session_id <> old.session_id or new.kind <> old.kind then
    perform private.fail('invalid_input');
  end if;
  if new.owner_id is distinct from old.owner_id and not private.is_session_gm(old.session_id) then
    perform private.fail('not_gm');
  end if;
  if new.kind = 'pc' and new.visible_to_players then
    new.visible_to_players := false;  -- PCs are always visible; the flag only means something for NPCs
  end if;
  if new.kind = 'campaign' then
    new.visible_to_players := true;   -- the campaign page is always readable by members
  end if;
  return new;
end $$;

-- create_character: allow one 'campaign' per session (GM only, like NPCs), always visible.
create or replace function public.create_character(p_session_id uuid, p_sheet jsonb)
returns uuid language plpgsql set search_path = '' as $$
declare
  v_kind text := coalesce(p_sheet ->> 'kind', 'pc');
  v_id   uuid;
begin
  perform private.require_uid();
  if v_kind not in ('pc','npc','template','campaign') then perform private.fail('invalid_input'); end if;
  if v_kind <> 'pc' and not private.is_session_gm(p_session_id) then perform private.fail('not_gm'); end if;
  if not private.is_session_member(p_session_id) then perform private.fail('not_member'); end if;

  if v_kind = 'campaign' and exists (select 1 from public.characters c where c.session_id = p_session_id and c.kind = 'campaign') then
    perform private.fail('invalid_input');
  end if;

  insert into public.characters (session_id, kind, owner_id, name, template, fate_points, refresh, position, visible_to_players)
  values (
    p_session_id, v_kind,
    case when v_kind = 'pc' then auth.uid() end,
    coalesce(nullif(btrim(p_sheet ->> 'name'), ''), 'Unnamed'),
    coalesce(nullif(p_sheet ->> 'template', 'custom'), case when v_kind = 'npc' then 'npc' else 'blank' end),
    coalesce((p_sheet ->> 'fate_points')::int, 3),
    coalesce((p_sheet ->> 'refresh')::int, 3),
    coalesce((p_sheet ->> 'position')::double precision, extract(epoch from now())),
    v_kind = 'campaign'
  ) returning id into v_id;

  perform private.write_sheet_contents(v_id, p_sheet);
  return v_id;
end $$;

-- roll_dice: the campaign page has nothing to roll.
create or replace function public.roll_dice(
  p_session_id   uuid,
  p_character_id uuid    default null,
  p_block_id     text    default null,
  p_bonus        int     default 0,
  p_label        text    default null,
  p_hidden       boolean default null)
returns public.rolls language plpgsql security definer set search_path = '' as $$
declare
  v_uid    uuid := private.require_uid();
  v_member public.session_members;
  v_is_gm  boolean;
  v_hidden boolean;
  v_char   public.characters;
  v_block  public.sheet_blocks;
  v_name   text;
  v_label  text := nullif(btrim(coalesce(p_label, '')), '');
  v_skill  int := 0;
  v_bonus  int := greatest(-20, least(20, coalesce(p_bonus, 0)));
  v_faces  smallint[];
  v_dice   int;
  r        public.rolls;
begin
  select * into v_member from public.session_members m where m.session_id = p_session_id and m.user_id = v_uid;
  if not found then perform private.fail('not_member'); end if;
  v_is_gm := v_member.role = 'gm';
  v_name := v_member.display_name;

  v_hidden := coalesce(p_hidden,
    v_is_gm and (select s.gm_roll_mode from public.sessions s where s.id = p_session_id) = 'closed');
  if v_hidden and not v_is_gm then perform private.fail('not_gm'); end if;

  if p_block_id is not null and p_character_id is null then perform private.fail('invalid_input'); end if;

  if p_character_id is not null then
    select * into v_char from public.characters c where c.id = p_character_id and c.session_id = p_session_id;
    if not found then perform private.fail('not_found'); end if;
    if v_char.kind in ('template','campaign') then perform private.fail('not_allowed'); end if;
    if v_char.kind = 'npc' and not v_is_gm then perform private.fail('not_gm'); end if;
    if not (v_is_gm or (v_char.kind = 'pc' and v_char.owner_id = v_uid)) then perform private.fail('not_allowed'); end if;
    if v_is_gm then v_name := 'GM · ' || v_char.name; end if;

    if p_block_id is not null then
      select * into v_block from public.sheet_blocks b
       where b.character_id = p_character_id and b.id = p_block_id and b.type = 'skill';
      if not found then perform private.fail('block_not_found'); end if;
      v_skill := (v_block.value #>> '{}')::int;
      v_label := coalesce(v_label, nullif(v_block.label, ''), 'Unnamed skill');
    end if;
  end if;

  v_faces := array[
    floor(random() * 3)::int - 1, floor(random() * 3)::int - 1,
    floor(random() * 3)::int - 1, floor(random() * 3)::int - 1]::smallint[];
  v_dice := v_faces[1] + v_faces[2] + v_faces[3] + v_faces[4];

  insert into public.rolls (session_id, user_id, character_id, roller_name, roller_color, is_hidden,
                            label, skill_value, bonus, faces, dice_total, total)
  values (p_session_id, v_uid, p_character_id, v_name, v_member.color, v_hidden,
          v_label, v_skill, v_bonus, v_faces, v_dice, v_dice + v_skill + v_bonus)
  returning * into r;

  if v_hidden then
    perform private.emit_event(p_session_id, 'hidden_roll', null,
      jsonb_build_object('roll_id', r.id, 'roller_name', r.roller_name, 'roller_color', r.roller_color));
  end if;
  return r;
end $$;

grant execute on function public.create_character(uuid, jsonb), public.roll_dice(uuid, uuid, text, int, text, boolean) to authenticated;
