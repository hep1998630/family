-- ============================================================
-- Family Tree — Merge two entries of the same person, and undo it
-- 010_merge_people.sql
--
-- «دمج أشخاص مكررين» (owner only, see MERGE.md). The same real person was
-- sometimes entered twice — e.g. a daughter in her own branch, and again
-- as a wife from outside in her husband's branch. merge_people() keeps one
-- entry (K) and deletes the other (D), after pointing everything that
-- pointed at D at K instead, in ONE transaction:
--
-- • D's parent links (as parent and as child) and marriages move to K. A
--   link K already has (either order for marriages) is deleted instead of
--   moved, so the unique constraints never fire.
-- • people.mother_id = D, shortcut cards of D, saved views of D → K.
-- • K's EMPTY nickname / birth_date / bio / photo_url / gender / mother_id
--   take D's values; K's own values are never overwritten. No photo file
--   is ever deleted. The name kept is the one the owner chose.
-- • The blocking conflicts the preview shows are checked again here:
--   different genders, a married couple, one an ancestor of the other,
--   two different fathers or mothers, a child getting two fathers/mothers.
--
-- It answers with a snapshot of everything it changed or deleted (D's full
-- row, the original values of every moved row, K before and after);
-- undo_merge(snapshot) puts all of it back — unless K or a moved row has
-- changed since, which it refuses rather than undo half.
--
-- Both run with the caller's rights (SECURITY INVOKER), so RLS still
-- applies, and refuse anyone but the owner. EXECUTE is granted to
-- signed-in users only; new functions get no grants by default (2026-05-30
-- Data API change, see 004, 007 and 009).
-- ============================================================

create or replace function public.merge_people(p jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  k_id      uuid := nullif(p->>'keep', '')::uuid;
  d_id      uuid := nullif(p->>'drop', '')::uuid;
  new_name  text := nullif(btrim(coalesce(p->>'name', '')), '');
  k         people;
  d         people;
  k_after   people;
  g         text;
  k_father  uuid; k_mother uuid; d_father uuid; d_mother uuid;
  problems  text[] := '{}';
  pc_deleted  jsonb; pc_moved jsonb;
  pt_deleted  jsonb; pt_moved jsonb;
  dup_pairs   uuid[];
  mothers     jsonb; shortcuts jsonb; views jsonb;
begin
  if not is_owner() then
    raise exception 'فقط مالك الموقع يمكنه دمج الأشخاص' using errcode = '42501';
  end if;
  if k_id is null or d_id is null or k_id = d_id then
    raise exception 'اختر شخصين مختلفين.' using errcode = '22023';
  end if;
  if new_name is not null and char_length(new_name) > 120 then
    raise exception 'الاسم أطول من 120 حرفاً.' using errcode = '22023';
  end if;

  select * into k from people where id = k_id for update;
  select * into d from people where id = d_id for update;
  if k.id is null or d.id is null then
    raise exception 'أحد الشخصين لم يعد موجوداً — حدّث الصفحة.' using errcode = 'P0002';
  end if;

  -- ── The blocking conflicts (as lib/merge/plan.ts) ──
  if k.is_shortcut or d.is_shortcut then
    problems := array_append(problems, 'لا يمكن دمج بطاقة اختصار — اختر الشخص الأصلي.');
  end if;
  if k.gender is not null and d.gender is not null and k.gender <> d.gender then
    problems := array_append(problems, 'الجنس مختلف: أحدهما ذكر والآخر أنثى.');
  end if;
  if exists (select 1 from partnerships
             where (person_a_id = k_id and person_b_id = d_id) or (person_a_id = d_id and person_b_id = k_id)) then
    problems := array_append(problems, 'هما زوجان — لا يمكن دمج زوجين.');
  end if;
  -- Ancestry over parent links and mothers, shortcut cards standing for their person.
  if exists (
    with recursive edges(child, parent) as (
      select coalesce(c.original_person_id, c.id), coalesce(pa.original_person_id, pa.id)
      from parent_child r join people c on c.id = r.child_id join people pa on pa.id = r.parent_id
      union
      select coalesce(c.original_person_id, c.id), coalesce(m.original_person_id, m.id)
      from people c join people m on m.id = c.mother_id
    ), up(start, id) as (
      select e.child, e.parent from edges e where e.child in (k_id, d_id)
      union
      select up.start, e.parent from edges e join up on e.child = up.id
    )
    select 1 from up where (start = k_id and id = d_id) or (start = d_id and id = k_id)
  ) then
    problems := array_append(problems, 'أحدهما من أصول الآخر (أب أو جد…).');
  end if;

  -- Each one's mother (mother_id, else a female parent) and father.
  select coalesce(
           (select coalesce(m.original_person_id, m.id) from people m where m.id = k.mother_id),
           (select coalesce(pa.original_person_id, pa.id) from parent_child r join people pa on pa.id = r.parent_id
            where r.child_id in (select id from people where id = k_id or original_person_id = k_id) and pa.gender = 'female' limit 1))
    into k_mother;
  select coalesce(
           (select coalesce(m.original_person_id, m.id) from people m where m.id = d.mother_id),
           (select coalesce(pa.original_person_id, pa.id) from parent_child r join people pa on pa.id = r.parent_id
            where r.child_id in (select id from people where id = d_id or original_person_id = d_id) and pa.gender = 'female' limit 1))
    into d_mother;
  select coalesce(pa.original_person_id, pa.id) into k_father
  from parent_child r join people pa on pa.id = r.parent_id
  where r.child_id in (select id from people where id = k_id or original_person_id = k_id)
    and pa.gender is distinct from 'female' and coalesce(pa.original_person_id, pa.id) is distinct from k_mother
  limit 1;
  select coalesce(pa.original_person_id, pa.id) into d_father
  from parent_child r join people pa on pa.id = r.parent_id
  where r.child_id in (select id from people where id = d_id or original_person_id = d_id)
    and pa.gender is distinct from 'female' and coalesce(pa.original_person_id, pa.id) is distinct from d_mother
  limit 1;
  if k_father is not null and d_father is not null and k_father <> d_father then
    problems := array_append(problems, 'الأب مختلف: ' || (select name from people where id = k_father) || ' / ' || (select name from people where id = d_father));
  end if;
  if k_mother is not null and d_mother is not null and k_mother <> d_mother then
    problems := array_append(problems, 'الأم مختلفة: ' || (select name from people where id = k_mother) || ' / ' || (select name from people where id = d_mother));
  end if;

  -- A child of D must not end up with two fathers or two mothers.
  -- (Skipped when the genders already differ: that conflict says it all.)
  g := case when k.gender <> d.gender then null else coalesce(k.gender, d.gender) end;
  if g = 'male' then
    problems := problems || array(
      select '«' || c.name || '» سيصبح له أبوان: ' || o.name || ' و' || k.name || '.'
      from parent_child r join people c on c.id = r.child_id
      join parent_child r2 on r2.child_id = r.child_id and r2.parent_id not in (k_id, d_id)
      join people o on o.id = r2.parent_id and o.gender = 'male'
      where r.parent_id = d_id);
    problems := problems || array(
      select '«' || d.name || '» مسجّل أمّاً لـ«' || c.name || '»، والشخص الباقي ذكر.'
      from people c where c.mother_id = d_id);
  elsif g = 'female' then
    problems := problems || array(
      select distinct '«' || c.name || '» ستصبح له أمّان: ' || o.name || ' و' || k.name || '.'
      from people c
      join people o on o.id <> all (array[k_id, d_id]) and (
            o.id = c.mother_id
         or (o.gender = 'female' and exists (select 1 from parent_child r2 where r2.child_id = c.id and r2.parent_id = o.id)))
      where c.id in (select child_id from parent_child where parent_id = d_id) or c.mother_id = d_id);
  end if;

  if array_length(problems, 1) > 0 then
    raise exception '%', 'لا يمكن الدمج: ' || array_to_string(problems, ' ؛ ') using errcode = '23514';
  end if;

  -- ── Parent links: delete those K already has, move the rest ──
  with del as (
    delete from parent_child r
    where (r.parent_id = d_id and exists (select 1 from parent_child x where x.parent_id = k_id and x.child_id = r.child_id))
       or (r.child_id = d_id and exists (select 1 from parent_child x where x.child_id = k_id and x.parent_id = r.parent_id))
    returning r.*
  )
  select coalesce(jsonb_agg(to_jsonb(del)), '[]') into pc_deleted from del;

  with old as (
    select id, parent_id, child_id from parent_child where parent_id = d_id or child_id = d_id for update
  ), upd as (
    update parent_child r
    set parent_id = case when r.parent_id = d_id then k_id else r.parent_id end,
        child_id  = case when r.child_id  = d_id then k_id else r.child_id  end
    from old where r.id = old.id
    returning old.id, old.parent_id, old.child_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'parent_id', parent_id, 'child_id', child_id)), '[]')
  into pc_moved from upd;

  -- ── Marriages: those K already has (either order — or D has twice) are
  --    deleted AFTER the saved views have moved, the rest move now. ──
  select coalesce(array_agg(r.id), '{}') into dup_pairs
  from partnerships r
  cross join lateral (select case when r.person_a_id = d_id then r.person_b_id else r.person_a_id end as other) o
  where (r.person_a_id = d_id or r.person_b_id = d_id)
    and (exists (select 1 from partnerships x
                 where (x.person_a_id = k_id and x.person_b_id = o.other) or (x.person_a_id = o.other and x.person_b_id = k_id))
      or exists (select 1 from partnerships x
                 where x.id < r.id
                   and ((x.person_a_id = d_id and x.person_b_id = o.other) or (x.person_a_id = o.other and x.person_b_id = d_id))));

  with old as (
    select id, person_a_id, person_b_id from partnerships
    where (person_a_id = d_id or person_b_id = d_id) and not (id = any(dup_pairs)) for update
  ), upd as (
    update partnerships r
    set person_a_id = case when r.person_a_id = d_id then k_id else r.person_a_id end,
        person_b_id = case when r.person_b_id = d_id then k_id else r.person_b_id end
    from old where r.id = old.id
    returning old.id, old.person_a_id, old.person_b_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'person_a_id', person_a_id, 'person_b_id', person_b_id)), '[]')
  into pt_moved from upd;

  -- ── Saved views (their partner check passes: K now has every partner D had) ──
  with old as (
    select id, top_person_id, partner_id from saved_views where top_person_id = d_id or partner_id = d_id for update
  ), upd as (
    update saved_views v
    set top_person_id = case when v.top_person_id = d_id then k_id else v.top_person_id end,
        partner_id    = case when v.partner_id    = d_id then k_id else v.partner_id    end
    from old where v.id = old.id
    returning old.id, old.top_person_id, old.partner_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'top_person_id', top_person_id, 'partner_id', partner_id)), '[]')
  into views from upd;

  with del as (delete from partnerships where id = any(dup_pairs) returning *)
  select coalesce(jsonb_agg(to_jsonb(del)), '[]') into pt_deleted from del;

  -- ── Mothers and shortcut cards ──
  with upd as (update people set mother_id = k_id where mother_id = d_id and id <> k_id returning id)
  select coalesce(jsonb_agg(id), '[]') into mothers from upd;
  with upd as (update people set original_person_id = k_id where original_person_id = d_id returning id)
  select coalesce(jsonb_agg(id), '[]') into shortcuts from upd;

  -- ── K: the chosen name, and only its EMPTY fields filled from D ──
  update people set
    name       = coalesce(new_name, name),
    nickname   = case when coalesce(nickname, '') = '' and coalesce(d.nickname, '') <> '' then d.nickname else nickname end,
    birth_date = case when coalesce(birth_date, '') = '' and coalesce(d.birth_date, '') <> '' then d.birth_date else birth_date end,
    bio        = case when coalesce(bio, '') = '' and coalesce(d.bio, '') <> '' then d.bio else bio end,
    photo_url  = case when coalesce(photo_url, '') = '' and coalesce(d.photo_url, '') <> '' then d.photo_url else photo_url end,
    gender     = coalesce(gender, d.gender),
    mother_id  = coalesce(mother_id, case when d.mother_id <> k_id then d.mother_id end)
  where id = k_id
  returning * into k_after;

  delete from people where id = d_id;

  return jsonb_build_object(
    'moved', jsonb_build_object(
      'parent_child', jsonb_array_length(pc_moved), 'partnerships', jsonb_array_length(pt_moved),
      'mothers', jsonb_array_length(mothers), 'shortcuts', jsonb_array_length(shortcuts),
      'saved_views', jsonb_array_length(views)),
    'removed_duplicates', jsonb_array_length(pc_deleted) + jsonb_array_length(pt_deleted),
    'snapshot', jsonb_build_object(
      'keep', k_id, 'drop', to_jsonb(d),
      'keep_before', to_jsonb(k), 'keep_after', to_jsonb(k_after),
      'parent_child_moved', pc_moved, 'parent_child_deleted', pc_deleted,
      'partnerships_moved', pt_moved, 'partnerships_deleted', pt_deleted,
      'mothers', mothers, 'shortcuts', shortcuts, 'saved_views', views));
end;
$$;

-- Puts back exactly what one merge_people() call changed: `s` is its
-- answer's `snapshot`. Refuses if K or any moved row has changed since.
create or replace function public.undo_merge(s jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  k_id  uuid := (s->>'keep')::uuid;
  d     people := jsonb_populate_record(null::people, s->'drop');
  kb    people := jsonb_populate_record(null::people, s->'keep_before');
  ka    people := jsonb_populate_record(null::people, s->'keep_after');
  k     people;
  changed boolean;
begin
  if not is_owner() then
    raise exception 'فقط مالك الموقع يمكنه التراجع عن الدمج' using errcode = '42501';
  end if;

  select * into k from people where id = k_id for update;
  changed := k.id is null
    or exists (select 1 from people where id = d.id)
    or (k.name, k.nickname, k.birth_date, k.bio, k.photo_url, k.gender, k.mother_id, k.root_id, k.is_shortcut, k.original_person_id)
       is distinct from
       (ka.name, ka.nickname, ka.birth_date, ka.bio, ka.photo_url, ka.gender, ka.mother_id, ka.root_id, ka.is_shortcut, ka.original_person_id)
    -- every moved row must still be as the merge left it
    or exists (select 1 from jsonb_array_elements(s->'parent_child_moved') m
               where not exists (select 1 from parent_child r where r.id = (m->>'id')::uuid
                 and r.parent_id = case when (m->>'parent_id')::uuid = d.id then k_id else (m->>'parent_id')::uuid end
                 and r.child_id  = case when (m->>'child_id')::uuid  = d.id then k_id else (m->>'child_id')::uuid  end))
    or exists (select 1 from jsonb_array_elements(s->'partnerships_moved') m
               where not exists (select 1 from partnerships r where r.id = (m->>'id')::uuid
                 and r.person_a_id = case when (m->>'person_a_id')::uuid = d.id then k_id else (m->>'person_a_id')::uuid end
                 and r.person_b_id = case when (m->>'person_b_id')::uuid = d.id then k_id else (m->>'person_b_id')::uuid end))
    or exists (select 1 from jsonb_array_elements_text(s->'mothers') m
               where not exists (select 1 from people x where x.id = m::uuid and x.mother_id = k_id))
    or exists (select 1 from jsonb_array_elements_text(s->'shortcuts') m
               where not exists (select 1 from people x where x.id = m::uuid and x.original_person_id = k_id))
    or exists (select 1 from jsonb_array_elements(s->'saved_views') m
               where not exists (select 1 from saved_views v where v.id = (m->>'id')::uuid
                 and v.top_person_id = case when (m->>'top_person_id')::uuid = d.id then k_id else (m->>'top_person_id')::uuid end
                 and v.partner_id is not distinct from
                     case when (m->>'partner_id')::uuid = d.id then k_id else (m->>'partner_id')::uuid end));
  if changed then
    raise exception 'لا يمكن التراجع: تغيّرت بيانات هذا الشخص أو روابطه بعد الدمج. عدّلها يدوياً.' using errcode = '40001';
  end if;

  -- D again, exactly as it was (same id).
  insert into people select (d).*;

  -- The links that were duplicates, and the moved ones back to D.
  insert into parent_child select * from jsonb_populate_recordset(null::parent_child, s->'parent_child_deleted');
  update parent_child r set parent_id = (m->>'parent_id')::uuid, child_id = (m->>'child_id')::uuid
  from jsonb_array_elements(s->'parent_child_moved') m where r.id = (m->>'id')::uuid;
  insert into partnerships select * from jsonb_populate_recordset(null::partnerships, s->'partnerships_deleted');
  update partnerships r set person_a_id = (m->>'person_a_id')::uuid, person_b_id = (m->>'person_b_id')::uuid
  from jsonb_array_elements(s->'partnerships_moved') m where r.id = (m->>'id')::uuid;

  -- Then what pointed at D (D's marriages exist again for the saved views' check).
  update people set mother_id = d.id where id in (select m::uuid from jsonb_array_elements_text(s->'mothers') m);
  update people set original_person_id = d.id where id in (select m::uuid from jsonb_array_elements_text(s->'shortcuts') m);
  update saved_views v set top_person_id = (m->>'top_person_id')::uuid, partner_id = (m->>'partner_id')::uuid
  from jsonb_array_elements(s->'saved_views') m where v.id = (m->>'id')::uuid;

  -- K as it was before.
  update people set name = kb.name, nickname = kb.nickname, birth_date = kb.birth_date, bio = kb.bio,
    photo_url = kb.photo_url, gender = kb.gender, mother_id = kb.mother_id
  where id = k_id;

  return jsonb_build_object('restored', d.id);
end;
$$;

revoke all on function public.merge_people(jsonb) from public, anon;
grant execute on function public.merge_people(jsonb) to authenticated;
revoke all on function public.undo_merge(jsonb) from public, anon;
grant execute on function public.undo_merge(jsonb) to authenticated;
