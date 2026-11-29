-- Fate Table: anyone can spotlight any row of a sheet they can see (SPEC §8.2).
--
-- Before: GM only, aspects and consequences only.
-- Now:
--   * Any member may highlight a block on a character they can see: any PC, the
--     campaign page, NPCs shown to players (the GM: any NPC). Templates are never shown.
--   * Every block type except separators and images. The pop-up text is built here
--     per type ("Fight +3", "Physical: 1 of 2 boxes ticked", "Ammo: 4/6", ...).
--   * Scene aspects stay GM-only.
--   * Clearing: the GM can clear anything; a player only a highlight they set.
--   * The payload says who set it (by, by_name, by_role) so the pop-up can say
--     "The GM highlights" or "Bea highlights".

create or replace function private.signed(p_n numeric)
returns text language sql immutable set search_path = '' as $$
  select case when p_n > 0 then '+' || p_n::text when p_n < 0 then '−' || abs(p_n)::text else '0' end
$$;
grant execute on function private.signed(numeric) to authenticated;

create or replace function public.set_spotlight(
  p_session_id      uuid,
  p_character_id    uuid default null,
  p_block_id        text default null,
  p_scene_aspect_id uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid    uuid := private.require_uid();
  v_member public.session_members;
  v_gm     boolean;
  v_cur    jsonb;
  v_sp     jsonb;
  v_a      record;
  v_b      record;
  v_text   text;
  v_label  text;
  v_total  int;
  v_ticked int;
begin
  select * into v_member from public.session_members m where m.session_id = p_session_id and m.user_id = v_uid;
  if not found then perform private.fail('not_member'); end if;
  v_gm := v_member.role = 'gm';
  select s.spotlight into v_cur from public.sessions s where s.id = p_session_id;

  if p_character_id is null and p_block_id is null and p_scene_aspect_id is null then
    -- Clear: the GM always; a player only their own highlight.
    if not v_gm and v_cur is not null and coalesce(v_cur ->> 'by', '') <> v_uid::text then
      perform private.fail('not_gm');
    end if;
    v_sp := null;

  elsif p_scene_aspect_id is not null then
    if not v_gm then perform private.fail('not_gm'); end if;
    select a.id, a.text, a.free_invokes, z.title as zone_title into v_a
      from public.scene_aspects a
      join public.sessions s on s.id = a.session_id and s.active_scene_id = a.scene_id
      left join public.scene_zones z on z.id = a.zone_id
     where a.id = p_scene_aspect_id and a.session_id = p_session_id;
    if not found then perform private.fail('invalid_spotlight'); end if;
    v_sp := jsonb_build_object('kind', 'scene_aspect', 'scene_aspect_id', v_a.id, 'text', v_a.text,
              'free_invokes', v_a.free_invokes, 'zone_title', v_a.zone_title);

  elsif p_character_id is not null and p_block_id is not null then
    select b.id, b.type, b.label, b.value, b.props, c.id as character_id, c.name, c.kind,
           c.visible_to_players, c.owner_id into v_b
      from public.sheet_blocks b
      join public.characters c on c.id = b.character_id
     where b.character_id = p_character_id and b.id = p_block_id and c.session_id = p_session_id
       and c.kind <> 'template' and b.type not in ('separator', 'image');
    if not found then perform private.fail('invalid_spotlight'); end if;
    -- Players may only point at what they can see (hidden NPCs don't exist for them).
    if not v_gm and not (v_b.kind in ('pc', 'campaign') or v_b.visible_to_players) then
      perform private.fail('invalid_spotlight');
    end if;

    v_label := nullif(btrim(v_b.label), '');
    case v_b.type
      when 'aspect', 'consequence', 'text' then
        v_text := btrim(coalesce(v_b.value #>> '{}', ''));
      when 'gear' then
        v_text := coalesce(v_label, 'Gear')
          || case when btrim(coalesce(v_b.value #>> '{}', '')) <> '' then ' — ' || btrim(v_b.value #>> '{}') else '' end
          || case when v_b.props ? 'quantity' then ' ×' || (v_b.props ->> 'quantity') else '' end;
      when 'skill' then
        v_text := coalesce(v_label, 'Unnamed skill') || ' ' || private.signed((v_b.value #>> '{}')::numeric);
      when 'counter' then
        v_text := coalesce(v_label, 'Counter') || ': ' || (v_b.value #>> '{}')
          || case when v_b.props ? 'max' then '/' || (v_b.props ->> 'max') else '' end;
      when 'number' then
        v_text := coalesce(v_label, 'Number') || ': ' || (v_b.value #>> '{}');
      when 'stress' then
        select count(*), count(*) filter (where (e ->> 'checked')::boolean)
          into v_total, v_ticked from jsonb_array_elements(v_b.value) e where not coalesce((e ->> 'disabled')::boolean, false);
        v_text := coalesce(v_label, 'Stress') || ': ' || v_ticked || ' of ' || v_total || ' box' || case when v_total = 1 then '' else 'es' end || ' ticked';
      else
        v_text := '';
    end case;
    if coalesce(v_text, '') = '' then perform private.fail('invalid_spotlight'); end if;

    v_sp := jsonb_build_object('kind', 'block', 'character_id', v_b.character_id, 'block_id', v_b.id,
              'block_type', v_b.type, 'label', v_b.label, 'text', v_text,
              'free_invokes', v_b.props -> 'free_invokes', 'character_kind', v_b.kind,
              'owner_id', v_b.owner_id,
              -- hidden NPCs: don't reveal whose it is
              'character_name', case when v_b.kind in ('pc', 'campaign') or v_b.visible_to_players then v_b.name end);
  else
    perform private.fail('invalid_spotlight');
  end if;

  if v_sp is not null then
    v_sp := jsonb_strip_nulls(v_sp) || jsonb_build_object(
      'set_at', now(), 'by', v_uid, 'by_name', v_member.display_name, 'by_role', v_member.role);
  end if;
  update public.sessions set spotlight = v_sp where id = p_session_id;
  return v_sp;
end $$;

grant execute on function public.set_spotlight(uuid, uuid, text, uuid) to authenticated;
